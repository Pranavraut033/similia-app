export type WebLocale = 'en' | 'hi';

export interface SiteCopy {
  lang: WebLocale;
  altLocale: WebLocale;
  altLabel: string;
  altHref: string;
  privacyHref: string;
  homeHref: string;
  preRelease: string;
  meta: {
    title: string;
    description: string;
  };
  nav: {
    skip: string;
    desk: string;
    voice: string;
    books: string;
    clinic: string;
    privacy: string;
    download: string;
  };
  hero: {
    eyebrow: string;
    headlineLine1: string;
    headlineLine2: string;
    subhead: string;
    primaryCta: string;
    secondaryCta: string;
  };
  desk: {
    eyebrow: string;
    badge: string;
    title: string;
    subtitle: string;
    disclaimer: string;
    tabLabel: string;
    editLabel: string;
    editHint: string;
    bookPanelLabel: string;
    addToRx: string;
    addedToRx: string;
    rxPanelLabel: string;
    rxEmpty: string;
    rxClear: string;
    syncStatus: string;
    syncIdle: string;
    syncDone: string;
    syncAction: string;
    playWave: string;
    pauseWave: string;
    samples: readonly {
      id: string;
      tab: string;
      langCode: string;
      transcript: string;
      matchedSymptom: string;
      bookKey: 'aconitum' | 'arsenicum' | 'belladonna' | 'bryonia';
    }[];
  };
  voice: {
    eyebrow: string;
    headline: string;
    body: string;
    noteTitle: string;
    noteBody: string;
  };
  books: {
    eyebrow: string;
    headline: string;
    body: string;
    sourceNote: string;
    volumes: readonly { year: string; title: string; author: string; kind: string; license: string }[];
    organonLabel: string;
  };
  workflow: {
    eyebrow: string;
    headline: string;
    body: string;
    items: readonly { idx: string; title: string; body: string }[];
  };
  privacy: {
    eyebrow: string;
    headline: string;
    body: string;
    rolesTitle: string;
    roles: readonly { role: string; access: string }[];
  };
  download: {
    eyebrow: string;
    headline: string;
    body: string;
    platforms: readonly {
      name: string;
      meta: string;
      ctaLabel: string;
      needsMarker: string;
    }[];
  };
  faq: {
    eyebrow: string;
    headline: string;
    items: readonly { q: string; a: string }[];
  };
  footer: {
    tagline: string;
    operator: string;
    contact: string;
    privacyLink: string;
  };
  privacyPage: {
    title: string;
    metaDescription: string;
    eyebrow: string;
    heading: string;
    intro: string;
    sections: readonly { heading: string; body: string }[];
    backHome: string;
  };
}

export const SITE_COPY: Record<WebLocale, SiteCopy> = {
  en: {
    lang: 'en',
    altLocale: 'hi',
    altLabel: 'हिन्दी',
    altHref: '/hi/',
    privacyHref: '/privacy/',
    homeHref: '/',
    preRelease: 'Pre-release. Do not use with real patient data yet.',
    meta: {
      title: 'Similia: an offline app for homeopathy clinics (pre-release)',
      description:
        'A homeopathy clinic app in development for Android, Windows and Mac: case notes, voice in Hindi, English, Gujarati and Marathi, classical books and prescriptions, kept on your own devices.',
    },
    nav: {
      skip: 'Skip to main content',
      desk: 'Demo',
      voice: 'Voice',
      books: 'Books',
      clinic: 'Clinic',
      privacy: 'Privacy',
      download: 'Download status',
    },
    hero: {
      eyebrow: 'SIMILIA · ANDROID, WINDOWS, MAC',
      headlineLine1: 'Case taking that stays',
      headlineLine2: 'inside your clinic.',
      subhead:
        'An app for homeopathy clinics that keeps patient records on your own devices. Take the case by voice or typing, look up classical books and write the prescription without internet.',
      primaryCta: 'Try the demo',
      secondaryCta: 'Download status',
    },
    desk: {
      eyebrow: '01 / TRY IT',
      badge: 'ILLUSTRATION, NOT THE APP',
      title: 'Speak, check the book, write the prescription.',
      subtitle: 'Pick a sample consultation, edit the words, then add the remedy to the prescription.',
      disclaimer:
        'Made-up sample cases. The excerpt from Boericke (1906) beside each one is picked by hand, not matched by the app.',
      tabLabel: 'Sample consultation language',
      editLabel: 'Transcript',
      editHint: 'Edit any word.',
      bookPanelLabel: 'From the book',
      addToRx: 'Add to prescription',
      addedToRx: 'Added',
      rxPanelLabel: 'A5 prescription',
      rxEmpty: 'Added remedies appear here.',
      rxClear: 'Clear',
      syncStatus: 'Clinic computer',
      syncIdle: 'Paired by QR code',
      syncDone: 'Sent over clinic Wi-Fi',
      syncAction: 'Show a sync',
      playWave: 'Play voice preview',
      pauseWave: 'Pause voice preview',
      samples: [
        {
          id: 'hi-en',
          tab: 'हिन्दी + EN',
          langCode: 'HI / EN',
          transcript:
            'रोगी को तीन दिन से sudden fever और severe anxiety है। कहता है कि रात को restlessness बहुत बढ़ जाती है, बार-बार जगह बदलता है।',
          matchedSymptom: 'Restlessness and anxiety',
          bookKey: 'aconitum',
        },
        {
          id: 'mr-en',
          tab: 'मराठी + EN',
          langCode: 'MR / EN',
          transcript:
            'रुग्णाला वारंवार weakness आणि burning sensation जाणवते। BP history आहे; midnight ला त्रास जास्त वाढतो.',
          matchedSymptom: 'Severe, deep-acting complaints',
          bookKey: 'arsenicum',
        },
        {
          id: 'gu-en',
          tab: 'ગુજરાતી + EN',
          langCode: 'GU / EN',
          transcript:
            'દર્દીને અચાનક તાવ સાથે hallucinations અને restlessness છે. light અને noise સહન નથી થતા, ખૂબ irritable છે.',
          matchedSymptom: 'Delirium and acute senses',
          bookKey: 'belladonna',
        },
        {
          id: 'en',
          tab: 'English',
          langCode: 'EN',
          transcript:
            'Stitching chest and joint pains; clearly worse by the slightest motion and noticeably better by complete rest and firm pressure.',
          matchedSymptom: 'Stitching pains, worse motion, better rest',
          bookKey: 'bryonia',
        },
      ],
    },
    voice: {
      eyebrow: '02 / VOICE',
      headline: 'Speak the way your clinic speaks.',
      body: 'Record in Hindi, English, Gujarati or Marathi, with medical terms mixed in. It is written down in the language spoken, not translated. The recording stays encrypted beside a transcript you can correct, and nothing records until the patient’s consent is logged.',
      noteTitle: 'How accurate it is',
      noteBody:
        'Transcription runs on the phone and is less accurate than large online services, especially with strong regional accents. It may write English words in Devanagari or Gujarati script. Check every transcript.',
    },
    books: {
      eyebrow: '03 / BOOKS',
      headline: 'Four classical books, offline.',
      body: 'Look up symptoms in the old texts themselves. Similia writes no remedy information of its own.',
      sourceNote:
        'The text comes from a compilation released as CC0 and has not yet been checked against scans. The Kent repertory in particular has scanning errors.',
      volumes: [
        {
          year: '1906',
          title: 'Pocket Manual of Homoeopathic Materia Medica',
          author: 'William Boericke, M.D.',
          kind: 'MATERIA MEDICA · 378 REMEDIES',
          license: 'CC0 1.0',
        },
        {
          year: '1897',
          title: 'Repertory of the Homoeopathic Materia Medica',
          author: 'James Tyler Kent',
          kind: 'REPERTORY · 59,114 RUBRICS',
          license: 'CC0 1.0',
        },
        {
          year: '1899',
          title: 'Leaders in Homoeopathic Therapeutics',
          author: 'E. B. Nash, M.D.',
          kind: 'MATERIA MEDICA',
          license: 'CC0 1.0',
        },
        {
          year: '1922',
          title: 'Organon of Medicine (6th Edition)',
          author: 'Samuel Hahnemann · tr. W. Boericke',
          kind: 'TREATISE · 291 APHORISMS',
          license: 'CC0 1.0',
        },
      ],
      organonLabel: 'Organon §1',
    },
    workflow: {
      eyebrow: '04 / THE CLINIC DAY',
      headline: 'One register for the front desk and the consulting room.',
      body: 'Android first, with a Windows and Mac companion on the same clinic Wi-Fi.',
      items: [
        {
          idx: '01',
          title: 'Case and history',
          body: 'Complaints, mind, physical generals and examination for each visit. Medical, family and allergy history for each patient.',
        },
        {
          idx: '02',
          title: 'Appointments',
          body: 'Book, reschedule or cancel. See who is waiting, who is in, and who did not come.',
        },
        {
          idx: '03',
          title: 'Prescriptions',
          body: 'Remedy, potency and dose for every visit, printed or shared as an A5 PDF in English or Hindi.',
        },
        {
          idx: '04',
          title: 'Follow-ups',
          body: 'A visit timeline with progress notes, and a reminder on the follow-up date you pick.',
        },
        {
          idx: '05',
          title: 'Fees',
          body: 'Charges and payments by cash, UPI or card, waivers, and who still owes.',
        },
        {
          idx: '06',
          title: 'Backup and restore',
          body: 'A backup encrypted with your passphrase, recordings included, that you can keep on Google Drive and restore on a new phone.',
        },
      ],
    },
    privacy: {
      eyebrow: '05 / YOUR DATA',
      headline: 'Patient records stay with the clinic.',
      body: 'There is no Similia cloud. Phones and the clinic computer sync over your own Wi-Fi, paired by scanning a QR code. The one thing that can leave is a backup you choose to save to Google Drive, encrypted before it goes.',
      rolesTitle: 'Three staff roles',
      roles: [
        {
          role: 'Admin doctor',
          access: 'Everything, including staff accounts, device pairing, backups, the audit log and fee waivers.',
        },
        {
          role: 'Doctor',
          access: 'Patients, cases, recordings, prescriptions, books, appointments and fees.',
        },
        {
          role: 'Receptionist',
          access: 'Patient details, appointments and fees. No case notes or recordings.',
        },
      ],
    },
    download: {
      eyebrow: '06 / DOWNLOAD',
      headline: 'Android first, with a Windows and Mac companion.',
      body: 'No installer is published yet. Similia is planned as a free download.',
      platforms: [
        {
          name: 'Android',
          meta: 'For phones. iOS later.',
          ctaLabel: 'Not published yet',
          needsMarker: '[NEEDS: Android APK URL & SHA-256]',
        },
        {
          name: 'Windows',
          meta: 'Companion that syncs with the phone.',
          ctaLabel: 'Not published yet',
          needsMarker: '[NEEDS: Windows MSI URL & SHA-256]',
        },
        {
          name: 'Mac',
          meta: 'Companion that syncs with the phone.',
          ctaLabel: 'Not published yet',
          needsMarker: '[NEEDS: macOS DMG URL & SHA-256]',
        },
      ],
    },
    faq: {
      eyebrow: '07 / QUESTIONS',
      headline: 'Before you install.',
      items: [
        {
          q: 'Can I use it in my clinic today?',
          a: 'Not yet. It is still in development and some features described here are not finished. Do not put real patient data in it.',
        },
        {
          q: 'Does it need internet?',
          a: 'Daily work does not. The speech model needs one download first: about 190 MB for the small model, or about 574 MB for the larger one on phones with 8 GB of memory or more.',
        },
        {
          q: 'What about the patient’s consent?',
          a: 'Recording is blocked until you log who agreed and how. Consent can be withdrawn later.',
        },
        {
          q: 'What if a phone is lost?',
          a: 'It is locked by PIN or fingerprint and the records are encrypted. You can cut that phone off from sync, and restore your backup on a new one. A forgotten backup passphrase cannot be recovered.',
        },
        {
          q: 'Why are Phatak, Synthesis or Murphy not included?',
          a: 'We have no licence for them. Similia includes only the four books listed above.',
        },
        {
          q: 'Is patient data uploaded anywhere?',
          a: 'Not to us. Records stay on your devices, unless you save an encrypted backup to Google Drive yourself.',
        },
      ],
    },
    footer: {
      tagline: 'Offline patient records for homeopathy clinics.',
      operator: 'Run by Pranav Raut, Berlin, Germany',
      contact: 'hello@pranavraut.dev',
      privacyLink: 'Privacy',
    },
    privacyPage: {
      title: 'Privacy | Similia',
      metaDescription: 'What this website collects and how the Similia app is designed to handle patient records.',
      eyebrow: 'PRIVACY',
      heading: 'Privacy',
      intro:
        'This page covers this website and describes how the Similia app is designed to handle records. The app is in development.',
      sections: [
        {
          heading: 'Who runs this site',
          body: 'Pranav Raut, Berlin, Germany. Contact: hello@pranavraut.dev.',
        },
        {
          heading: 'This website',
          body: 'No cookies, no analytics, no ads, and no files loaded from other companies. What you type in the demo stays in your browser. [NEEDS: hosting provider and what its server logs keep]',
        },
        {
          heading: 'If you email us',
          body: 'Your message is handled by Zoho Mail and used to answer you. Transfers outside the EU rely on EU standard contractual clauses, as Zoho states. Privacy requests are answered within 30 days.',
        },
        {
          heading: 'Your rights',
          body: 'You can ask to see, correct or delete what we hold about you. You can also complain to the Berlin data protection authority (datenschutz-berlin.de).',
        },
        {
          heading: 'Patient records in the app',
          body: 'Records and recordings are stored encrypted on the clinic’s own devices and sync over its own Wi-Fi. We receive none of them. A backup leaves the devices only if you save it somewhere, such as Google Drive, and it is encrypted with your passphrase first.',
        },
      ],
      backHome: '← Back to Similia home',
    },
  },
  hi: {
    lang: 'hi',
    altLocale: 'en',
    altLabel: 'English',
    altHref: '/',
    privacyHref: '/hi/privacy/',
    homeHref: '/hi/',
    preRelease: 'प्री-रिलीज़। अभी असली रोगी डेटा के साथ उपयोग न करें।',
    meta: {
      title: 'Similia: होम्योपैथी क्लिनिक के लिए ऑफ़लाइन ऐप (प्री-रिलीज़)',
      description:
        'Android, Windows और Mac के लिए विकासाधीन होम्योपैथी क्लिनिक ऐप: केस नोट्स, हिन्दी, अंग्रेज़ी, गुजराती और मराठी में आवाज़, क्लासिकल पुस्तकें और नुस्खे, आपके अपने डिवाइस पर।',
    },
    nav: {
      skip: 'मुख्य सामग्री पर जाएं',
      desk: 'डेमो',
      voice: 'आवाज़',
      books: 'पुस्तकें',
      clinic: 'क्लिनिक',
      privacy: 'गोपनीयता',
      download: 'डाउनलोड स्थिति',
    },
    hero: {
      eyebrow: 'SIMILIA · ANDROID, WINDOWS, MAC',
      headlineLine1: 'केस टेकिंग जो आपके',
      headlineLine2: 'क्लिनिक के भीतर रहे।',
      subhead:
        'होम्योपैथी क्लिनिक के लिए ऐसा ऐप जो रोगी रिकॉर्ड आपके अपने डिवाइस पर रखता है। बोलकर या लिखकर केस लें, क्लासिकल पुस्तकें देखें और बिना इंटरनेट के नुस्खा लिखें।',
      primaryCta: 'डेमो आज़माएं',
      secondaryCta: 'डाउनलोड स्थिति',
    },
    desk: {
      eyebrow: '01 / आज़माकर देखें',
      badge: 'उदाहरण चित्र, असली ऐप नहीं',
      title: 'बोलें, पुस्तक में देखें, नुस्खा लिखें।',
      subtitle: 'कोई नमूना परामर्श चुनें, शब्द बदलें, फिर औषधि को नुस्खे में जोड़ें।',
      disclaimer:
        'नमूना केस काल्पनिक हैं। हर एक के साथ दिया Boericke (1906) का अंश हाथ से चुना गया है, ऐप ने मिलान नहीं किया है।',
      tabLabel: 'नमूना परामर्श की भाषा',
      editLabel: 'ट्रांसक्रिप्ट',
      editHint: 'कोई भी शब्द बदलें।',
      bookPanelLabel: 'पुस्तक से',
      addToRx: 'नुस्खे में जोड़ें',
      addedToRx: 'जोड़ दिया',
      rxPanelLabel: 'A5 नुस्खा',
      rxEmpty: 'जोड़ी गई औषधियाँ यहाँ दिखेंगी।',
      rxClear: 'साफ़ करें',
      syncStatus: 'क्लिनिक कंप्यूटर',
      syncIdle: 'QR कोड से जुड़ा',
      syncDone: 'क्लिनिक Wi-Fi पर भेजा गया',
      syncAction: 'सिंक करके दिखाएं',
      playWave: 'आवाज़ पूर्वावलोकन चलाएं',
      pauseWave: 'आवाज़ पूर्वावलोकन रोकें',
      samples: [
        {
          id: 'hi-en',
          tab: 'हिन्दी + EN',
          langCode: 'HI / EN',
          transcript:
            'रोगी को तीन दिन से sudden fever और severe anxiety है। कहता है कि रात को restlessness बहुत बढ़ जाती है, बार-बार जगह बदलता है।',
          matchedSymptom: 'बेचैनी और घबराहट',
          bookKey: 'aconitum',
        },
        {
          id: 'mr-en',
          tab: 'मराठी + EN',
          langCode: 'MR / EN',
          transcript:
            'रुग्णाला वारंवार weakness आणि burning sensation जाणवते। BP history आहे; midnight ला त्रास जास्त वाढतो.',
          matchedSymptom: 'गंभीर, गहरी शिकायतें',
          bookKey: 'arsenicum',
        },
        {
          id: 'gu-en',
          tab: 'ગુજરાતી + EN',
          langCode: 'GU / EN',
          transcript:
            'દર્દીને અચાનક તાવ સાથે hallucinations અને restlessness છે. light અને noise સહન નથી થતા, ખૂબ irritable છે.',
          matchedSymptom: 'प्रलाप और तीव्र संवेदनाएँ',
          bookKey: 'belladonna',
        },
        {
          id: 'en',
          tab: 'English',
          langCode: 'EN',
          transcript:
            'Stitching chest and joint pains; clearly worse by the slightest motion and noticeably better by complete rest and firm pressure.',
          matchedSymptom: 'चुभन जैसा दर्द, हिलने से बढ़े, आराम से घटे',
          bookKey: 'bryonia',
        },
      ],
    },
    voice: {
      eyebrow: '02 / आवाज़',
      headline: 'वैसे बोलें जैसे आपका क्लिनिक बोलता है।',
      body: 'हिन्दी, अंग्रेज़ी, गुजराती या मराठी में रिकॉर्ड करें, बीच में मेडिकल शब्द भी चलेंगे। जिस भाषा में बोला गया, उसी में लिखा जाता है, अनुवाद नहीं होता। रिकॉर्डिंग एन्क्रिप्टेड रहती है, ट्रांसक्रिप्ट आप सुधार सकते हैं, और रोगी की सहमति दर्ज होने तक कुछ भी रिकॉर्ड नहीं होता।',
      noteTitle: 'यह कितना सटीक है',
      noteBody:
        'ट्रांसक्रिप्शन फ़ोन पर ही होता है और बड़ी ऑनलाइन सेवाओं से कम सटीक है, ख़ासकर तेज़ क्षेत्रीय उच्चारण पर। अंग्रेज़ी शब्द देवनागरी या गुजराती लिपि में लिखे जा सकते हैं। हर ट्रांसक्रिप्ट जाँचें।',
    },
    books: {
      eyebrow: '03 / पुस्तकें',
      headline: 'चार क्लासिकल पुस्तकें, ऑफ़लाइन।',
      body: 'लक्षण पुराने मूल ग्रंथों में ही खोजें। Similia अपनी ओर से कोई औषधि जानकारी नहीं लिखता।',
      sourceNote:
        'पाठ CC0 के तहत जारी एक संकलन से है और अभी स्कैन से मिलाया नहीं गया है। ख़ासकर Kent रेपर्टरी में स्कैनिंग की गलतियाँ हैं।',
      volumes: [
        {
          year: '1906',
          title: 'Pocket Manual of Homoeopathic Materia Medica',
          author: 'William Boericke, M.D.',
          kind: 'मटेरिया मेडिका · 378 औषधियाँ',
          license: 'CC0 1.0',
        },
        {
          year: '1897',
          title: 'Repertory of the Homoeopathic Materia Medica',
          author: 'James Tyler Kent',
          kind: 'रेपर्टरी · 59,114 रूब्रिक',
          license: 'CC0 1.0',
        },
        {
          year: '1899',
          title: 'Leaders in Homoeopathic Therapeutics',
          author: 'E. B. Nash, M.D.',
          kind: 'मटेरिया मेडिका',
          license: 'CC0 1.0',
        },
        {
          year: '1922',
          title: 'Organon of Medicine (6th Edition)',
          author: 'Samuel Hahnemann · tr. W. Boericke',
          kind: 'ग्रंथ · 291 सूत्र',
          license: 'CC0 1.0',
        },
      ],
      organonLabel: 'Organon §1',
    },
    workflow: {
      eyebrow: '04 / क्लिनिक का दिन',
      headline: 'रिसेप्शन और परामर्श कक्ष के लिए एक रजिस्टर।',
      body: 'पहले Android, और उसी क्लिनिक Wi-Fi पर Windows व Mac साथी ऐप।',
      items: [
        {
          idx: '01',
          title: 'केस और इतिहास',
          body: 'हर विज़िट की शिकायतें, मानसिक लक्षण, शारीरिक सामान्य लक्षण और जाँच। हर रोगी का चिकित्सीय, पारिवारिक और एलर्जी इतिहास।',
        },
        {
          idx: '02',
          title: 'अपॉइंटमेंट',
          body: 'बुक करें, समय बदलें या रद्द करें। देखें कौन इंतज़ार में है, कौन अंदर है और कौन नहीं आया।',
        },
        {
          idx: '03',
          title: 'नुस्खे',
          body: 'हर विज़िट की औषधि, पोटेंसी और खुराक, अंग्रेज़ी या हिन्दी के A5 PDF में प्रिंट या साझा करें।',
        },
        {
          idx: '04',
          title: 'फ़ॉलो-अप',
          body: 'प्रगति नोट्स वाली विज़िट टाइमलाइन, और आपकी चुनी तारीख़ पर रिमाइंडर।',
        },
        {
          idx: '05',
          title: 'शुल्क',
          body: 'शुल्क, नकद, UPI या कार्ड से भुगतान, माफ़ी, और किसका बकाया है।',
        },
        {
          idx: '06',
          title: 'बैकअप और वापसी',
          body: 'आपके पासफ़्रेज़ से एन्क्रिप्टेड बैकअप, रिकॉर्डिंग समेत, जिसे Google Drive पर रखकर नए फ़ोन पर वापस ला सकते हैं।',
        },
      ],
    },
    privacy: {
      eyebrow: '05 / आपका डेटा',
      headline: 'रोगी रिकॉर्ड क्लिनिक के पास रहते हैं।',
      body: 'Similia का कोई क्लाउड नहीं है। फ़ोन और क्लिनिक कंप्यूटर आपके अपने Wi-Fi पर सिंक होते हैं और QR कोड स्कैन करके जुड़ते हैं। बाहर केवल वह बैकअप जा सकता है जिसे आप ख़ुद Google Drive पर रखें, और वह जाने से पहले एन्क्रिप्ट होता है।',
      rolesTitle: 'तीन स्टाफ़ भूमिकाएँ',
      roles: [
        {
          role: 'मुख्य चिकित्सक',
          access: 'सब कुछ, जिसमें स्टाफ़ खाते, डिवाइस जोड़ना, बैकअप, ऑडिट लॉग और शुल्क माफ़ी शामिल हैं।',
        },
        {
          role: 'चिकित्सक',
          access: 'रोगी, केस, रिकॉर्डिंग, नुस्खे, पुस्तकें, अपॉइंटमेंट और शुल्क।',
        },
        {
          role: 'रिसेप्शनिस्ट',
          access: 'रोगी विवरण, अपॉइंटमेंट और शुल्क। केस नोट्स या रिकॉर्डिंग नहीं।',
        },
      ],
    },
    download: {
      eyebrow: '06 / डाउनलोड',
      headline: 'पहले Android, साथ में Windows और Mac ऐप।',
      body: 'अभी कोई इंस्टॉलर प्रकाशित नहीं हुआ है। Similia को निःशुल्क डाउनलोड के रूप में देने की योजना है।',
      platforms: [
        {
          name: 'Android',
          meta: 'फ़ोन के लिए। iOS बाद में।',
          ctaLabel: 'अभी प्रकाशित नहीं',
          needsMarker: '[NEEDS: Android APK URL & SHA-256]',
        },
        {
          name: 'Windows',
          meta: 'फ़ोन से सिंक होने वाला साथी ऐप।',
          ctaLabel: 'अभी प्रकाशित नहीं',
          needsMarker: '[NEEDS: Windows MSI URL & SHA-256]',
        },
        {
          name: 'Mac',
          meta: 'फ़ोन से सिंक होने वाला साथी ऐप।',
          ctaLabel: 'अभी प्रकाशित नहीं',
          needsMarker: '[NEEDS: macOS DMG URL & SHA-256]',
        },
      ],
    },
    faq: {
      eyebrow: '07 / प्रश्नोत्तर',
      headline: 'इंस्टॉल करने से पहले।',
      items: [
        {
          q: 'क्या मैं इसे आज अपने क्लिनिक में उपयोग कर सकता हूँ?',
          a: 'अभी नहीं। ऐप विकासाधीन है और यहाँ बताई कुछ सुविधाएँ पूरी नहीं हुई हैं। इसमें असली रोगी डेटा न डालें।',
        },
        {
          q: 'क्या इंटरनेट चाहिए?',
          a: 'रोज़ के काम के लिए नहीं। पहले आवाज़ का मॉडल एक बार डाउनलोड करना होता है: छोटा लगभग 190 MB, या 8 GB अथवा अधिक मेमोरी वाले फ़ोन के लिए बड़ा लगभग 574 MB।',
        },
        {
          q: 'रोगी की सहमति का क्या?',
          a: 'किसने और कैसे सहमति दी, यह दर्ज करने तक रिकॉर्डिंग बंद रहती है। सहमति बाद में वापस ली जा सकती है।',
        },
        {
          q: 'फ़ोन खो जाए तो?',
          a: 'वह पिन या फ़िंगरप्रिंट से बंद रहता है और रिकॉर्ड एन्क्रिप्टेड होते हैं। आप उस फ़ोन को सिंक से हटा सकते हैं और नए फ़ोन पर बैकअप वापस ला सकते हैं। भूला हुआ बैकअप पासफ़्रेज़ वापस नहीं मिल सकता।',
        },
        {
          q: 'Phatak, Synthesis या Murphy क्यों नहीं हैं?',
          a: 'हमारे पास उनका लाइसेंस नहीं है। Similia में केवल ऊपर बताई चार पुस्तकें हैं।',
        },
        {
          q: 'क्या रोगी डेटा कहीं अपलोड होता है?',
          a: 'हमारे पास नहीं। रिकॉर्ड आपके डिवाइस पर रहते हैं, जब तक आप ख़ुद एन्क्रिप्टेड बैकअप Google Drive पर न रखें।',
        },
      ],
    },
    footer: {
      tagline: 'होम्योपैथी क्लिनिक के लिए ऑफ़लाइन रोगी रिकॉर्ड।',
      operator: 'संचालक: Pranav Raut, Berlin, Germany',
      contact: 'hello@pranavraut.dev',
      privacyLink: 'गोपनीयता',
    },
    privacyPage: {
      title: 'गोपनीयता | Similia',
      metaDescription: 'यह वेबसाइट क्या इकट्ठा करती है और Similia ऐप रोगी रिकॉर्ड को कैसे संभालने के लिए बना है।',
      eyebrow: 'गोपनीयता',
      heading: 'गोपनीयता',
      intro: 'यह पृष्ठ इस वेबसाइट के बारे में है और बताता है कि Similia ऐप रिकॉर्ड कैसे संभालने के लिए बना है। ऐप अभी विकासाधीन है।',
      sections: [
        {
          heading: 'यह साइट कौन चलाता है',
          body: 'Pranav Raut, Berlin, Germany। संपर्क: hello@pranavraut.dev।',
        },
        {
          heading: 'यह वेबसाइट',
          body: 'कोई कुकी, एनालिटिक्स या विज्ञापन नहीं, और किसी दूसरी कंपनी से कोई फ़ाइल नहीं ली जाती। डेमो में लिखी बात आपके ब्राउज़र में ही रहती है। [NEEDS: hosting provider and what its server logs keep]',
        },
        {
          heading: 'यदि आप ईमेल करें',
          body: 'आपका संदेश Zoho Mail के ज़रिए मिलता है और केवल उत्तर देने के लिए उपयोग होता है। EU के बाहर भेजने का आधार EU की मानक संविदा धाराएँ हैं, जैसा Zoho बताता है। गोपनीयता अनुरोधों का उत्तर 30 दिन के भीतर दिया जाता है।',
        },
        {
          heading: 'आपके अधिकार',
          body: 'आप अपने बारे में रखी जानकारी देखने, सुधारने या हटाने के लिए कह सकते हैं। आप Berlin के डेटा संरक्षण प्राधिकरण (datenschutz-berlin.de) से शिकायत भी कर सकते हैं।',
        },
        {
          heading: 'ऐप में रोगी रिकॉर्ड',
          body: 'रिकॉर्ड और रिकॉर्डिंग क्लिनिक के अपने डिवाइस पर एन्क्रिप्टेड रहते हैं और उसी के Wi-Fi पर सिंक होते हैं। हमें कुछ नहीं मिलता। बैकअप डिवाइस से बाहर तभी जाता है जब आप उसे कहीं रखें, जैसे Google Drive, और उससे पहले वह आपके पासफ़्रेज़ से एन्क्रिप्ट होता है।',
        },
      ],
      backHome: '← Similia मुख्य पृष्ठ पर लौटें',
    },
  },
};
