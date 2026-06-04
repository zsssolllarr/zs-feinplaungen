const Busboy = require('busboy');

const FORM_ID = process.env.JOTFORM_FORM_ID || '261543045360046';
const API_KEY = process.env.JOTFORM_API_KEY;

function parseMultipart(event){
  return new Promise((resolve, reject) => {
    const headers = {};
    for (const [k, v] of Object.entries(event.headers || {})) headers[k.toLowerCase()] = v;

    const bb = Busboy({ headers });
    const fields = {};
    const fileNames = {};

    bb.on('field', (name, value) => { fields[name] = value; });

    bb.on('file', (name, file, info) => {
      const filename = info && info.filename ? info.filename : '';
      if (filename) {
        if (!fileNames[name]) fileNames[name] = [];
        fileNames[name].push(filename);
      }
      file.resume();
    });

    bb.on('error', reject);
    bb.on('finish', () => resolve({ fields, fileNames }));

    const bodyBuffer = Buffer.from(event.body || '', event.isBase64Encoded ? 'base64' : 'utf8');
    bb.end(bodyBuffer);
  });
}

async function getQuestions(){
  const res = await fetch(`https://api.jotform.com/form/${FORM_ID}/questions?apiKey=${encodeURIComponent(API_KEY)}`);
  const json = await res.json();
  if (!res.ok || json.responseCode !== 200) {
    throw new Error('Jotform Formularfragen konnten nicht geladen werden');
  }
  return json.content || {};
}

function clean(s){
  return String(s || '').toLowerCase().replace(/&amp;/g,'&').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
}

function findQid(questions, titles){
  const wanted = titles.map(clean);
  for (const [qid, q] of Object.entries(questions)) {
    const t = clean(q.text || q.name || '');
    if (wanted.some(w => t === w || t.includes(w) || w.includes(t))) return qid;
  }
  return null;
}

function fileText(fileNames, name){
  return fileNames[name] && fileNames[name].length ? fileNames[name].join(', ') : '—';
}

function v(fields, name){
  return fields[name] && String(fields[name]).trim() ? fields[name] : '—';
}

function buildFullSummary(fields, fileNames){
  const baseSummary = fields.zusammenfassung || '';
  const uploadSummary = `
### Uploads / Dateinamen
Dachbilder: ${fileText(fileNames,'dachbilder')}
Modulbelegung: ${fileText(fileNames,'modulbelegung')}
Fassade: ${fileText(fileNames,'fassade_einzeichnung')}
Leitungsweg innen: ${fileText(fileNames,'leitungsweg_innen')}
Umgebung Gesamt: ${fileText(fileNames,'bild_umgebung_gesamt')}
Speicher nah: ${fileText(fileNames,'bild_speicher_nah')}
WR nah: ${fileText(fileNames,'bild_wr_nah')}
Zählerkasten: ${fileText(fileNames,'bild_zaehler_detail')}
HAK: ${fileText(fileNames,'bild_hak_detail')}
Erdung: ${fileText(fileNames,'bild_erdung_detail')}
Kabelweg ZK → WR: ${fileText(fileNames,'bild_kabelweg_zk_wr')}
Transportweg: ${fileText(fileNames,'bild_transportweg')}
Sonstige: ${fileText(fileNames,'bild_sonstige')}
`;

  return `${baseSummary}\n\n${uploadSummary}`.trim();
}

exports.handler = async (event) => {
  try{
    if (event.httpMethod !== 'POST') {
      return { statusCode: 405, body: JSON.stringify({ success:false, message:'Falsche Methode' }) };
    }
    if (!API_KEY) {
      return { statusCode: 500, body: JSON.stringify({ success:false, message:'JOTFORM_API_KEY fehlt in Netlify' }) };
    }

    const { fields, fileNames } = await parseMultipart(event);
    const questions = await getQuestions();

    const summary = buildFullSummary(fields, fileNames);

    const params = new URLSearchParams();

    const mappings = [
      ['kundenname', ['Kundenname']],
      ['projektnummer', ['Projekt-/Angebotsnummer', 'Projekt Angebotsnummer']],
      ['adresse', ['Objektadresse']],
      ['telefon', ['Telefon']],
      ['kunden_email', ['Kunden-E-Mail', 'Kunden Email']],
      ['erfasst_von', ['Erfasst von']],
      ['datum', ['Datum Feinplanung']],
    ];

    for (const [htmlName, titles] of mappings) {
      const qid = findQid(questions, titles);
      const value = fields[htmlName];
      if (qid && value && String(value).trim()) {
        params.append(`submission[${qid}]`, value);
      }
    }

    // Put the complete premium HTML summary into a safe long-text field.
    let summaryQid = findQid(questions, [
      'Feinplanung Zusammenfassung',
      'Zusammenfassung',
      'Kunden-/Zugangshinweise',
      'Kunden Zugangshinweise',
      'Produkt-Hinweise',
      'Elektro-Hinweise'
    ]);

    if (!summaryQid) {
      // Last fallback: any textarea
      for (const [qid, q] of Object.entries(questions)) {
        if (String(q.type || '').includes('textarea')) {
          summaryQid = qid;
          break;
        }
      }
    }

    if (!summaryQid) {
      throw new Error('Kein Langtextfeld in Jotform gefunden');
    }

    params.append(`submission[${summaryQid}]`, summary);

    const submitRes = await fetch(
      `https://api.jotform.com/form/${FORM_ID}/submissions?apiKey=${encodeURIComponent(API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params
      }
    );

    const submitJson = await submitRes.json();

    if (!submitRes.ok || (submitJson.responseCode && submitJson.responseCode !== 200)) {
      const msg = submitJson.message || submitJson.error || 'Jotform hat die Einsendung abgelehnt';
      return { statusCode: 500, body: JSON.stringify({ success:false, message: msg }) };
    }

    return { statusCode: 200, body: JSON.stringify({ success:true, message:'Feinplanung wurde an Jotform gesendet' }) };
  }catch(err){
    return { statusCode: 500, body: JSON.stringify({ success:false, message: err.message || 'Unbekannter Serverfehler' }) };
  }
};
