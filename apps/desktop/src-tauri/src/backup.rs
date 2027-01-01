//! Encrypted files both apps read: backups (SIMB version 2) and recordings (SIMA version 2).
//! The byte layout is in docs/sync-contract.md; the phone's side is BackupCodec.kt.
use crate::crypto::{decrypt_sima, random_hex};
use ring::{aead, pbkdf2};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, BufWriter, Read, Seek, SeekFrom, Write},
    num::NonZeroU32,
    path::{Path, PathBuf},
};

const BACKUP_CHUNK: usize = 1 << 20;
const BACKUP_ITERATIONS: u32 = 600_000;
const BACKUP_HEADER: usize = 4 + 1 + 4 + 16 + 8;
const AUDIO_HEADER: usize = 4 + 1 + 8;
const TAG: usize = 16;
pub const MIN_PASSPHRASE: usize = 10;
const WRONG: &str = "Wrong passphrase, or the backup file is damaged";

fn damaged() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "wrong key or damaged file")
}

fn sealing_key(key: &[u8; 32]) -> aead::LessSafeKey {
    aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, key).expect("32-byte key"))
}

/// The nonce prefix is always the last 8 bytes of the header.
fn nonce(header: &[u8], counter: u32) -> aead::Nonce {
    let mut n = [0u8; 12];
    n[..8].copy_from_slice(&header[header.len() - 8..]);
    n[8..].copy_from_slice(&counter.to_be_bytes());
    aead::Nonce::assume_unique_for_key(n)
}

fn aad(header: &[u8], last: bool) -> aead::Aad<Vec<u8>> {
    aead::Aad::from([header, &[last as u8]].concat())
}

/// Splits what is written into sealed chunks. Call `finish`, or the file reads as cut off.
pub struct ChunkWriter<W: Write> {
    out: W,
    key: aead::LessSafeKey,
    header: Vec<u8>,
    chunk: usize,
    buf: Vec<u8>,
    counter: u32,
}

impl<W: Write> ChunkWriter<W> {
    pub fn new(mut out: W, key: &[u8; 32], header: Vec<u8>, chunk: usize) -> io::Result<Self> {
        out.write_all(&header)?;
        Ok(Self { out, key: sealing_key(key), header, chunk, buf: Vec::with_capacity(chunk + TAG), counter: 0 })
    }

    fn emit(&mut self, last: bool) -> io::Result<()> {
        self.key
            .seal_in_place_append_tag(nonce(&self.header, self.counter), aad(&self.header, last), &mut self.buf)
            .map_err(|_| damaged())?;
        self.counter = self.counter.checked_add(1).ok_or_else(damaged)?;
        self.out.write_all(&(self.buf.len() as u32).to_be_bytes())?;
        self.out.write_all(&self.buf)?;
        self.buf.clear();
        Ok(())
    }

    pub fn finish(mut self) -> io::Result<W> {
        self.emit(true)?;
        self.out.flush()?;
        Ok(self.out)
    }
}

impl<W: Write> Write for ChunkWriter<W> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        // A full chunk goes out only when more follows, so the last one is known at finish().
        if self.buf.len() == self.chunk {
            self.emit(false)?;
        }
        let n = data.len().min(self.chunk - self.buf.len());
        self.buf.extend_from_slice(&data[..n]);
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Reads any part of a chunked file, holding one chunk in memory. Every chunk but the last has the same size.
pub struct ChunkReader<R: Read + Seek> {
    input: R,
    key: aead::LessSafeKey,
    header: Vec<u8>,
    chunk: u64,
    chunks: u64,
    len: u64,
    pos: u64,
    open: Option<(u64, Vec<u8>)>,
}

impl<R: Read + Seek> ChunkReader<R> {
    fn new(mut input: R, key: &[u8; 32], header: Vec<u8>) -> io::Result<Self> {
        let start = header.len() as u64;
        let body = input.seek(SeekFrom::End(0))?.checked_sub(start).ok_or_else(damaged)?;
        input.seek(SeekFrom::Start(start))?;
        let mut first = [0u8; 4];
        input.read_exact(&mut first)?;
        let sealed = u32::from_be_bytes(first) as u64;
        if !(TAG as u64..=(BACKUP_CHUNK + TAG) as u64).contains(&sealed) {
            return Err(damaged());
        }
        let step = 4 + sealed;
        let chunks = body.div_ceil(step);
        let last = body - (chunks - 1) * step;
        let len = (chunks - 1) * (sealed - TAG as u64) + last.checked_sub(4 + TAG as u64).ok_or_else(damaged)?;
        let mut me = Self { input, key: sealing_key(key), header, chunk: sealed - TAG as u64, chunks, len, pos: 0, open: None };
        // Fails now, not halfway, if the end of the file is missing.
        me.load(chunks - 1)?;
        Ok(me)
    }

    fn load(&mut self, index: u64) -> io::Result<()> {
        if self.open.as_ref().is_some_and(|(i, _)| *i == index) {
            return Ok(());
        }
        let last = index == self.chunks - 1;
        let size = if last { self.len - index * self.chunk } else { self.chunk } as usize + TAG;
        self.input.seek(SeekFrom::Start(self.header.len() as u64 + index * (4 + self.chunk + TAG as u64)))?;
        let mut length = [0u8; 4];
        self.input.read_exact(&mut length)?;
        if u32::from_be_bytes(length) as usize != size {
            return Err(damaged());
        }
        let mut buf = vec![0u8; size];
        self.input.read_exact(&mut buf)?;
        let counter = u32::try_from(index).map_err(|_| damaged())?;
        let plain = self.key.open_in_place(nonce(&self.header, counter), aad(&self.header, last), &mut buf).map_err(|_| damaged())?.len();
        buf.truncate(plain);
        self.open = Some((index, buf));
        Ok(())
    }
}

impl<R: Read + Seek> Read for ChunkReader<R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.pos >= self.len || out.is_empty() {
            return Ok(0);
        }
        let index = self.pos / self.chunk;
        self.load(index)?;
        let (_, buf) = self.open.as_ref().ok_or_else(damaged)?;
        let from = (self.pos - index * self.chunk) as usize;
        let n = out.len().min(buf.len() - from);
        out[..n].copy_from_slice(&buf[from..from + n]);
        self.pos += n as u64;
        Ok(n)
    }
}

impl<R: Read + Seek> Seek for ChunkReader<R> {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let pos = match to {
            SeekFrom::Start(n) => n as i64,
            SeekFrom::End(n) => self.len as i64 + n,
            SeekFrom::Current(n) => self.pos as i64 + n,
        };
        self.pos = u64::try_from(pos).map_err(|_| damaged())?;
        Ok(self.pos)
    }
}

fn random(n: usize) -> Vec<u8> {
    hex::decode(random_hex(n)).expect("hex")
}

fn passphrase_key(passphrase: &str, salt: &[u8], iterations: u32) -> [u8; 32] {
    let mut key = [0u8; 32];
    let rounds = NonZeroU32::new(iterations).unwrap_or(NonZeroU32::MIN);
    pbkdf2::derive(pbkdf2::PBKDF2_HMAC_SHA256, rounds, salt, passphrase.as_bytes(), &mut key);
    key
}

/// Writes one file with the keys, the database and all audio. Hold the database lock while it runs.
/// The file appears under `dest` only once it is complete. Returns its size.
pub fn write_backup(dest: &Path, passphrase: &str, keys_json: &str, db: &Path, audio_dir: &Path) -> Result<u64, String> {
    if passphrase.chars().count() < MIN_PASSPHRASE {
        return Err(format!("Use at least {MIN_PASSPHRASE} characters for the passphrase"));
    }
    let mut part = dest.as_os_str().to_owned();
    part.push(".part");
    let part = PathBuf::from(part);
    let run = || -> io::Result<u64> {
        let salt = random(16);
        let header = [&b"SIMB\x02"[..], &BACKUP_ITERATIONS.to_be_bytes(), &salt, &random(8)].concat();
        let key = passphrase_key(passphrase, &salt, BACKUP_ITERATIONS);
        let sealed = ChunkWriter::new(BufWriter::new(File::create(&part)?), &key, header, BACKUP_CHUNK)?;
        let mut zip = zip::ZipWriter::new_stream(sealed);
        // Deflated, not stored: Java cannot stream a stored entry whose size comes after it.
        let options = zip::write::SimpleFileOptions::default().large_file(false).compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("keys.json", options)?;
        zip.write_all(keys_json.as_bytes())?;
        zip.start_file("similia.db", options)?;
        io::copy(&mut File::open(db)?, &mut zip)?;
        if audio_dir.is_dir() {
            for entry in std::fs::read_dir(audio_dir)? {
                let path = entry?.path();
                if path.extension().is_some_and(|e| e == "sima") {
                    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
                    zip.start_file(format!("audio/{name}"), options)?;
                    io::copy(&mut File::open(&path)?, &mut zip)?;
                }
            }
        }
        let file = zip.finish()?.into_inner().finish()?.into_inner().map_err(|e| e.into_error())?;
        file.sync_all()?;
        let size = file.metadata()?.len();
        std::fs::rename(&part, dest)?;
        Ok(size)
    };
    run().map_err(|e| {
        let _ = std::fs::remove_file(&part);
        format!("The backup could not be saved: {e}")
    })
}

/// Unpacks a backup from either app into an empty `staging` folder: keys.json, similia.db and
/// audio/<sha256>.sima. On any failure the folder is removed.
pub fn read_backup(source: &Path, passphrase: &str, staging: &Path) -> Result<(), String> {
    let wrong = |_| WRONG.to_string();
    let run = || -> Result<(), String> {
        let mut file = File::open(source).map_err(|e| format!("Cannot open the backup: {e}"))?;
        let mut header = vec![0u8; BACKUP_HEADER];
        file.read_exact(&mut header).map_err(|_| "This is not a Similia backup")?;
        if &header[..4] != b"SIMB" {
            return Err("This is not a Similia backup".into());
        }
        if header[4] != 2 {
            return Err("This backup was made by a different version of Similia".into());
        }
        let iterations = u32::from_be_bytes([header[5], header[6], header[7], header[8]]);
        if !(100_000..=5_000_000).contains(&iterations) {
            return Err(WRONG.into());
        }
        let key = passphrase_key(passphrase, &header[9..25], iterations);
        let mut zip = zip::ZipArchive::new(ChunkReader::new(file, &key, header).map_err(wrong)?).map_err(|_| WRONG)?;
        std::fs::create_dir_all(staging.join("audio")).map_err(|e| e.to_string())?;
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i).map_err(|_| WRONG)?;
            let name = entry.name().map_err(|_| WRONG)?.into_owned();
            let target = match name.as_str() {
                "keys.json" | "similia.db" => staging.join(&name),
                _ if name.starts_with("audio/") && name.ends_with(".sima") => staging.join("audio/incoming"),
                _ => continue,
            };
            let mut out = File::create(&target).map_err(|e| e.to_string())?;
            let mut hash = Sha256::new();
            let mut buf = vec![0u8; 1 << 16];
            loop {
                let n = entry.read(&mut buf).map_err(|_| WRONG)?;
                if n == 0 {
                    break;
                }
                hash.update(&buf[..n]);
                out.write_all(&buf[..n]).map_err(|e| format!("Not enough space, or the disk failed: {e}"))?;
            }
            if name.starts_with("audio/") {
                // Older phone backups name audio by date; here it always goes by its hash.
                let named = staging.join(format!("audio/{}.sima", hex::encode(hash.finalize())));
                std::fs::rename(&target, named).map_err(|e| e.to_string())?;
            }
        }
        if !staging.join("keys.json").is_file() || !staging.join("similia.db").is_file() {
            return Err(WRONG.into());
        }
        Ok(())
    };
    if staging.exists() {
        return Err("The folder for unpacking is not empty".into());
    }
    run().inspect_err(|_| {
        let _ = std::fs::remove_dir_all(staging);
    })
}

/// A recording, played as WAV. Opens one chunk at a time, so an hour of sound is never in memory whole.
pub struct Wav {
    head: Vec<u8>,
    /// None for the first builds' recordings, sealed in one piece: those are opened whole, into `head`.
    pcm: Option<ChunkReader<File>>,
}

impl Wav {
    pub fn open(path: &Path, key: &[u8; 32]) -> Result<Self, String> {
        let mut file = File::open(path).map_err(|e| format!("Cannot open the recording: {e}"))?;
        let mut header = vec![0u8; AUDIO_HEADER];
        file.read_exact(&mut header).map_err(|_| "The recording is damaged")?;
        if &header[..5] == b"SIMA\x01" {
            let head = decrypt_sima(&std::fs::read(path).map_err(|e| e.to_string())?, key)?;
            return Ok(Self { head, pcm: None });
        }
        if &header[..5] != b"SIMA\x02" {
            return Err("This is not a Similia recording".into());
        }
        let pcm = ChunkReader::new(file, key, header).map_err(|e| format!("The recording cannot be opened: {e}"))?;
        let size = u32::try_from(pcm.len).ok().filter(|n| *n < u32::MAX - 36).ok_or("The recording is too long")?;
        let mut head = Vec::with_capacity(44);
        // 16 kHz, one channel, 16 bits: the only thing the phone records.
        head.extend_from_slice(b"RIFF");
        head.extend_from_slice(&(36 + size).to_le_bytes());
        head.extend_from_slice(b"WAVEfmt ");
        head.extend_from_slice(&16u32.to_le_bytes());
        head.extend_from_slice(&1u16.to_le_bytes());
        head.extend_from_slice(&1u16.to_le_bytes());
        head.extend_from_slice(&16_000u32.to_le_bytes());
        head.extend_from_slice(&32_000u32.to_le_bytes());
        head.extend_from_slice(&2u16.to_le_bytes());
        head.extend_from_slice(&16u16.to_le_bytes());
        head.extend_from_slice(b"data");
        head.extend_from_slice(&size.to_le_bytes());
        Ok(Self { head, pcm: Some(pcm) })
    }

    pub fn len(&self) -> u64 {
        self.head.len() as u64 + self.pcm.as_ref().map_or(0, |p| p.len)
    }

    /// Up to `max` bytes from `start`.
    pub fn read(&mut self, start: u64, max: u64) -> Result<Vec<u8>, String> {
        let head = self.head.len() as u64;
        let mut out: Vec<u8> = self.head.iter().skip(start as usize).take(max as usize).copied().collect();
        if let Some(pcm) = &mut self.pcm {
            let damaged = |e: io::Error| format!("The recording is damaged: {e}");
            pcm.seek(SeekFrom::Start(start.saturating_sub(head))).map_err(damaged)?;
            pcm.take(max - out.len() as u64).read_to_end(&mut out).map_err(damaged)?;
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_audio_wav(path: &Path, key: &[u8; 32]) -> Result<Vec<u8>, String> {
        let mut wav = Wav::open(path, key)?;
        let len = wav.len();
        wav.read(0, len)
    }

    const PASSPHRASE: &str = "invented passphrase";

    struct Dir(PathBuf);
    impl Dir {
        fn new() -> Self {
            let d = std::env::temp_dir().join(format!("similia-backup-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(d.join("audio")).unwrap();
            Self(d)
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../packages/core/fixtures").join(name)
    }

    #[test]
    fn a_backup_comes_back_whole_or_not_at_all() {
        let d = Dir::new();
        // More than two chunks, and not compressible.
        let db = random(2_500_000);
        let audio = random(1_200_000);
        let sha = hex::encode(Sha256::digest(&audio));
        std::fs::write(d.0.join("similia.db"), &db).unwrap();
        std::fs::write(d.0.join(format!("audio/{sha}.sima")), &audio).unwrap();
        std::fs::write(d.0.join("audio/half.part"), b"x").unwrap();
        let file = d.0.join("b.simb");
        assert!(write_backup(&file, "short", "{}", &d.0.join("similia.db"), &d.0.join("audio")).is_err());
        let size = write_backup(&file, PASSPHRASE, "{}", &d.0.join("similia.db"), &d.0.join("audio")).unwrap();
        let bytes = std::fs::read(&file).unwrap();
        assert_eq!(size, bytes.len() as u64);

        let out = d.0.join("out");
        read_backup(&file, PASSPHRASE, &out).unwrap();
        assert_eq!(std::fs::read(out.join("similia.db")).unwrap(), db);
        assert_eq!(std::fs::read(out.join(format!("audio/{sha}.sima"))).unwrap(), audio);
        assert_eq!(std::fs::read_dir(out.join("audio")).unwrap().count(), 1);

        let refused = |name: &str, bytes: &[u8], passphrase: &str| {
            let (file, out) = (d.0.join("bad.simb"), d.0.join("bad"));
            std::fs::write(&file, bytes).unwrap();
            assert_eq!(read_backup(&file, passphrase, &out).unwrap_err(), WRONG, "{name}");
            assert!(!out.exists(), "{name}");
        };
        refused("passphrase", &bytes, "another passphrase");
        refused("cut short", &bytes[..bytes.len() - 1], PASSPHRASE);
        // Cut exactly between two chunks.
        refused("last chunk gone", &bytes[..BACKUP_HEADER + 4 + BACKUP_CHUNK + TAG], PASSPHRASE);
        let mut changed = bytes.clone();
        changed[BACKUP_HEADER + 100] ^= 1;
        refused("changed", &changed, PASSPHRASE);
    }

    #[test]
    fn reads_a_backup_the_phone_wrote() {
        let d = Dir::new();
        let out = d.0.join("out");
        read_backup(&fixture("backup-phone.simb"), PASSPHRASE, &out).unwrap();
        assert!(std::fs::read_to_string(out.join("keys.json")).unwrap().contains(&"42".repeat(32)));
        let text: String = rusqlite::Connection::open(out.join("similia.db")).unwrap().query_row("SELECT a FROM t", [], |r| r.get(0)).unwrap();
        assert_eq!(text, "from the phone");
        // The recording inside goes by its hash now, and still opens.
        let sha = hex::encode(Sha256::digest(std::fs::read(fixture("recording-v2.sima")).unwrap()));
        assert!(read_audio_wav(&out.join(format!("audio/{sha}.sima")), &[0x42; 32]).is_ok());
    }

    #[test]
    fn opens_both_kinds_of_recording() {
        let wav = read_audio_wav(&fixture("recording-v2.sima"), &[0x42; 32]).unwrap();
        assert_eq!((&wav[..4], &wav[36..40], wav.len()), (&b"RIFF"[..], &b"data"[..], 144));
        let samples: Vec<i16> = wav[44..].chunks(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
        assert_eq!(samples, (0..50).map(|i| i * 100 - 2500).collect::<Vec<i16>>());
        assert!(read_audio_wav(&fixture("recording-v2.sima"), &[0; 32]).is_err());
        // Any piece, across the header and the 40-byte chunks, is the same as cutting the whole.
        let mut open = Wav::open(&fixture("recording-v2.sima"), &[0x42; 32]).unwrap();
        for start in 0..=144u64 {
            for max in [1, 7, 60, 500] {
                let end = (start + max).min(144) as usize;
                assert_eq!(open.read(start, max).unwrap(), wav[start as usize..end], "{start}+{max}");
            }
        }

        let d = Dir::new();
        // After a crash the phone cuts the half-written tail and closes with an empty chunk.
        let file = d.0.join("a.sima");
        let mut w = ChunkWriter::new(File::create(&file).unwrap(), &[7; 32], [&b"SIMA\x02"[..], &[0; 8]].concat(), 32).unwrap();
        w.write_all(&[1; 64]).unwrap();
        w.emit(false).unwrap();
        w.finish().unwrap();
        assert_eq!(read_audio_wav(&file, &[7; 32]).unwrap().len(), 44 + 64);

        std::fs::write(&file, crate::crypto::encrypt_sima(b"RIFF old", &[7; 32]).unwrap().0).unwrap();
        assert_eq!(read_audio_wav(&file, &[7; 32]).unwrap(), b"RIFF old");
    }

    /// Writes the file the phone's reader is checked with: SIMILIA_WRITE_FIXTURE=1 cargo test desktop_fixture
    #[test]
    fn reads_the_desktop_fixture() {
        let file = fixture("backup-desktop.simb");
        let d = Dir::new();
        if std::env::var_os("SIMILIA_WRITE_FIXTURE").is_some() {
            let db = d.0.join("similia.db");
            rusqlite::Connection::open(&db).unwrap().execute_batch("CREATE TABLE t (a TEXT); INSERT INTO t VALUES ('from the computer');").unwrap();
            let audio = std::fs::read(fixture("recording-v2.sima")).unwrap();
            std::fs::write(d.0.join(format!("audio/{}.sima", hex::encode(Sha256::digest(&audio)))), audio).unwrap();
            let keys = format!("{{\"dbKey\":\"{}\",\"audioKey\":\"{}\"}}", "11".repeat(32), "42".repeat(32));
            write_backup(&file, PASSPHRASE, &keys, &db, &d.0.join("audio")).unwrap();
        }
        read_backup(&file, PASSPHRASE, &d.0.join("out")).unwrap();
    }
}
