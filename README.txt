తెలంగాణ సురక్ష - పూర్తి site (E-Paper + Admin + జిల్లా Users)
==============================================================

site లో ఉన్నవి
---------------
  /                 హోమ్: E-Paper button + Login (జిల్లా User / Admin)
  /epaper/          E-Paper - అందరికీ, login అవసరం లేదు
  /admin.html       Admin: అన్ని జిల్లాల చిరునామాలు, Excel, Labels print, జిల్లా users, E-Paper upload
  /district.html    జిల్లా user: తమ జిల్లా చిరునామాలు నింపడం / మార్చడం
  /mapper.html      Admin: ప్రతి పేజీలో వార్తల crop డబ్బాలు (వార్తల Map)

folder లో
  worker.js         login, database పనులు (మార్చనవసరం లేదు)
  wrangler.jsonc    Cloudflare అమరికలు (Database ID ఒక్కసారి పెట్టాలి)
  public\           pages, e-paper
  public\epaper\papers\   రోజువారీ PDF లు (DD-MM-YYYY.pdf)


ఒక్కసారి ఏర్పాటు (కంప్యూటర్‌లో, సుమారు 30 నిమిషాలు)
====================================================

STEP 1 - GitHub లో పెట్టడం
  1) github.com లో login > పైన + > New repository
  2) Name: telangana-suraksha   > Private > Create repository
  3) "uploading an existing file" నొక్కండి
  4) ఈ folder లోపల ఉన్నవన్నీ (worker.js, wrangler.jsonc, README.txt, public folder) ఒకేసారి లాగి వదలండి
     (folder ను కాదు - దాని లోపల ఉన్నవి. repository లో నేరుగా worker.js కనిపించాలి)
  5) Commit changes

STEP 2 - Database తయారీ (Cloudflare)
  1) dash.cloudflare.com > Storage & databases > D1 SQL database > Create database
  2) Name: suraksha-db  > Create
  3) వచ్చిన పేజీలో "Database ID" (పొడవైన అక్షరాలు, అంకెలు) copy చేయండి

STEP 3 - Database ID ని GitHub లో పెట్టడం
  1) GitHub లో telangana-suraksha > wrangler.jsonc తెరవండి > పైన కుడి వైపు ✏ (Edit)
  2) PASTE-YOUR-DATABASE-ID-HERE ను తీసేసి, copy చేసిన ID పెట్టండి ("  " గుర్తులు అలాగే ఉండాలి)
  3) Commit changes

STEP 4 - Site ను Cloudflare లో నడపడం
  1) Cloudflare > Compute (Workers & Pages) > Create > Workers > "Import a repository"
  2) GitHub ను కలపండి > telangana-suraksha repository ఎంచుకోండి
  3) Project name: telangana-suraksha   (ఇదే పేరు ఉండాలి - వేరేది పెడితే deploy fail అవుతుంది)
  4) మిగతావి అలాగే వదిలి Deploy
  5) 1-2 నిమిషాల్లో telangana-suraksha.<మీ-పేరు>.workers.dev link వస్తుంది

STEP 5 - Admin తయారీ (మొదటిసారి మాత్రమే)
  1) ఆ link తెరవండి - "మొదటిసారి: Admin తయారీ" వస్తుంది
  2) Admin User ID, password (కనీసం 8 అక్షరాలు) పెట్టండి - ఇవి గుర్తుంచుకోండి!
  3) Admin > జిల్లా Users లో ఒక్కో జిల్లాకు User ID, password చేర్చి విలేకరులకు పంపండి
  4) Admin > E-Paper లో ఈ link పెట్టి Save:
     https://github.com/<మీ-GitHub-పేరు>/telangana-suraksha/upload/main/public/epaper/papers

STEP 6 - telanganasuraksha.com కలపడం
  1) Cloudflare హోమ్ > "Add a domain" > telanganasuraksha.com > Free plan
  2) Cloudflare రెండు nameservers ఇస్తుంది (ఉదా: xxx.ns.cloudflare.com)
  3) WordPress.com > Domains > telanganasuraksha.com > Name servers (Show advanced settings)
     > "Use custom name servers" > ఆ రెండూ పెట్టి Save
     (గమనిక: దీని తర్వాత WordPress site ఈ domain లో కనిపించదు)
  4) Cloudflare లో domain "Active" అయ్యే వరకు ఆగండి (కొన్ని నిమిషాలు - కొన్ని గంటలు; email వస్తుంది)
  5) Workers > telangana-suraksha > Settings > Domains & Routes > Add > Custom domain
     > telanganasuraksha.com > Add.   మళ్ళీ Add > www.telanganasuraksha.com
  ⚠ Domain renewal WordPress లోనే - 24 మార్చి 2027 లోపు payment పెట్టండి.


రోజూ: E-Paper upload
=====================
  1) PDF పేరు:  DD-MM-YYYY.pdf   (ఉదా: 04-12-2026.pdf; 25 MB లోపు)
  2) Admin > E-Paper > "ఈ రోజు PDF upload" > GitHub పేజీ తెరుచుకుంటుంది
  3) PDF లాగి వదలండి > Commit changes
  4) 1-2 నిమిషాల్లో site లో వస్తుంది
  5) వార్తల Map (crop పర్ఫెక్ట్‌గా రావడానికి):
     Admin > E-Paper > "వార్తల Map" > తేదీ ఎంచుకోండి > ప్రతి పేజీలో "Auto" నొక్కి,
     తప్పు డబ్బాలు సరిచేసి (అంచులు లాగడం / Delete / కొత్తది గీయడం) > Save > తర్వాతి పేజీ
     Map లేని పేజీల్లో site దానంతటదే వార్తలను ఊహిస్తుంది.


జాగ్రత్తలు
-----------
- GitHub, Cloudflare accounts కు 2-step verification ఆన్ చేయండి.
- Admin password ఎవరికీ ఇవ్వకండి. జిల్లా వాళ్ళకి వాళ్ళ User ID మాత్రమే.
- విలేకరి మారితే: Admin > జిల్లా Users > "Password మార్చు" లేదా "ఆపివేయి".
- జిల్లా users చిరునామాలు చేర్చగలరు, మార్చగలరు; తీసేయడం admin మాత్రమే.
- చిరునామాల backup: Admin > చిరునామాలు > Excel - నెలకు ఒకసారి download చేసి దాచుకోండి.
