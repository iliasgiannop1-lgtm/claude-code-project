// Αυτόματες δοκιμές για την εφαρμογή «Γιορτές και γενέθλια».
// Τρέχουν σε headless Chromium με Playwright:  node tests/app.test.js
// Το tests/sample.vcf έχει μόνο ψεύτικες επαφές. Το Google Calendar αντικαθίσταται
// από ψεύτικο connector, οπότε καμία δοκιμή δεν αγγίζει πραγματικό ημερολόγιο.
const path = require('path');
const { chromium } = require('playwright');

const PAGE = 'file://' + path.join(__dirname, '..', 'giortes', 'index.html');
const VCF = path.join(__dirname, 'sample.vcf');
let failed = 0;
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) failed++; };

async function newPage(browser, fakeClaude) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  if (fakeClaude) {
    await page.addInitScript(() => {
      window.__calls = []; window.__saved = [];
      let n = 0;
      const mcp = { callTool: async (server, tool, input) => {
        window.__calls.push({ server, tool, input });
        if (tool === 'list_calendars') return { payload: { calendars: [
          { id: 'me@example.com', summary: 'Me', primary: true, accessRole: 'owner' },
          { id: 'abc@group.calendar.google.com', summary: 'Γιορτές & Γενέθλια', accessRole: 'owner' },
          { id: 'hol', summary: 'Holidays', accessRole: 'reader' } ] } };
        if (tool === 'create_event') return { payload: { id: 'ev' + (++n) } };
        return { payload: {} };
      } };
      const dl = { save: async r => { window.__saved.push(r); return { status: 'saved' }; } };
      window.claude = { use: async name => name === 'mcp' ? mcp : name === 'downloads' ? dl : null };
    });
  }
  await page.goto(PAGE);
  await page.waitForTimeout(400);
  return { page, errors, ctx };
}

async function importSample(page) {
  await page.click('.tab[data-v=import]');
  await page.setInputFiles('#vcf', VCF);
  await page.waitForTimeout(200);
  const stats = (await page.textContent('#impStats')).replace(/\s+/g, ' ');
  await page.click('#doImp');
  await page.waitForTimeout(500);
  return stats;
}

(async () => {
  const browser = await chromium.launch();

  // 1. Υπολογισμοί ημερομηνιών και εορτολόγιο
  {
    const { page, errors, ctx } = await newPage(browser, false);
    const r = await page.evaluate(() => {
      const T = window.giortesTest, f = d => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
      return {
        easter: [2024, 2025, 2026, 2027].map(y => f(T.easter(y))),
        geo2024: f(T.ruleDate('GEO', 2024)), geo2026: f(T.ruleDate('GEO', 2026)),
        allSaints2027: f(T.ruleDate('E+56', 2027)),
        kostas: T.lookup('Κώστας').map(e => e.id), giorgos: T.lookup('giorgos').map(e => e.id),
        voula: T.lookup('Βούλα').map(e => e.id), first: T.guessFirst('Παπαδόπουλος Γιώργος')
      };
    });
    check(r.easter.join(',') === '2024-5-5,2025-4-20,2026-4-12,2027-5-2', 'ορθόδοξο Πάσχα 2024 έως 2027: ' + r.easter.join(', '));
    check(r.geo2024 === '2024-5-6', 'Αγίου Γεωργίου 2024 μεταφέρεται στη Δευτέρα του Πάσχα');
    check(r.geo2026 === '2026-4-23', 'Αγίου Γεωργίου 2026 μένει 23 Απριλίου');
    check(r.allSaints2027 === '2027-6-27', 'Αγίων Πάντων 2027');
    check(r.kostas[0] === 'kon', 'Κώστας γιορτάζει των Αγίων Κωνσταντίνου και Ελένης');
    check(r.giorgos[0] === 'geo', 'λατινικό όνομα giorgos αναγνωρίζεται');
    check(r.voula.join(',') === 'par,sta', 'Βούλα: Αγίας Παρασκευής και εναλλακτικά του Σταυρού');
    check(r.first === 'Γιώργος', 'βρίσκει το μικρό όνομα όταν το επώνυμο είναι πρώτο');
    check(!errors.length, 'χωρίς σφάλματα σελίδας' + (errors.length ? ': ' + errors.join(' | ') : ''));
    await ctx.close();
  }

  // 2. Εισαγωγή, επεξεργασία και αποθήκευση έξω από το Claude
  {
    const { page, errors, ctx } = await newPage(browser, false);
    const stats = await importSample(page);
    check(/7επαφές στο αρχείο/.test(stats) && /1διπλές, ενώθηκαν/.test(stats), 'η ίδια επαφή δύο φορές στο αρχείο ενώνεται σε μία');
    check(/Μπήκαν 6 επαφές/.test(await page.textContent('#impMsg')), 'εισαγωγή 6 επαφών από το .vcf (και Android quoted printable)');
    await page.click('.tab[data-v=contacts]');
    const rows = await page.$$eval('.c', els => els.map(e => e.innerText));
    check(rows.some(t => /Ελένη Στέλλα/.test(t)), 'διαβάζει όνομα κωδικοποιημένο σε quoted printable');
    check(rows.some(t => /Γιώργος Παπαδόπουλος[\s\S]*1 παιδί[\s\S]*1 επέτειος/.test(t)), 'φέρνει παιδί και επέτειο από το iPhone');
    check(rows.some(t => /Μαρία Κωνσταντίνου[\s\S]*Γεν\. 28 Δεκ ·/.test(t)), 'γενέθλια χωρίς έτος (X-APPLE-OMIT-YEAR)');
    check(rows.some(t => /Υδραυλικός[\s\S]*Χωρίς γιορτή/.test(t)), 'όνομα χωρίς άγιο μένει χωρίς γιορτή');

    await page.click('.c >> text=Γιώργος Παπαδόπουλος');
    await page.selectOption('#f0-d', '3'); await page.selectOption('#f0-m', '5'); await page.fill('#f0-y', '2018');
    check(/Ηλικία σήμερα: \d+/.test(await page.textContent('#f0-age')), 'υπολογίζει την ηλικία του παιδιού');
    check(/Αγίου Νικολάου/.test(await page.$eval('#f0-nd', s => s.options[s.selectedIndex].textContent)), 'γιορτή παιδιού αυτόματα από το όνομα');
    await page.click('#edSave');
    await page.waitForTimeout(400);

    await page.click('.tab[data-v=upcoming]');
    await page.click('#rng [data-r="366"]');
    const up = await page.$$eval('.day', els => els.map(e => e.innerText).join('\n'));
    check(/Νίκος[\s\S]*κλείνει τα \d+/.test(up), 'τα γενέθλια του παιδιού εμφανίζονται στα Επόμενα με ηλικία');

    await page.reload(); await page.waitForTimeout(500);
    await page.click('.tab[data-v=contacts]');
    check((await page.$$('.c')).length === 6, 'τα στοιχεία μένουν μετά από ανανέωση της σελίδας (αποθήκευση στη συσκευή)');
    check(!errors.length, 'χωρίς σφάλματα σελίδας' + (errors.length ? ': ' + errors.join(' | ') : ''));
    await ctx.close();
  }

  // 3. Συγχρονισμός με ψεύτικο Google Calendar και αρχείο .ics
  {
    const { page, errors, ctx } = await newPage(browser, true);
    await importSample(page);
    await page.click('.tab[data-v=calendar]');
    await page.click('#calConn');
    await page.waitForTimeout(300);
    const opts = await page.$eval('#calSel', s => [...s.options].map(o => o.value));
    check(opts.includes('abc@group.calendar.google.com') && !opts.includes('hol'), 'δείχνει μόνο ημερολόγια όπου μπορεί να γράψει');
    await page.selectOption('#calSel', 'abc@group.calendar.google.com');
    await page.check('#r1');
    await page.click('#calSync');
    await page.waitForTimeout(800);
    const calls = await page.evaluate(() => window.__calls);
    const creates = calls.filter(c => c.tool === 'create_event');
    check(creates.length === 10, `δημιουργεί 10 γεγονότα (έγιναν ${creates.length})`);
    check(creates.every(c => c.input.calendarId === 'abc@group.calendar.google.com'), 'γράφει στο ημερολόγιο που διάλεξες');
    check(creates.every(c => c.input.overrideReminders.map(r => r.minutes).join(',') === '0,780'), 'ειδοποίηση το πρωί και το προηγούμενο βράδυ');
    const grouped = creates.find(c => /^Γιορτάζουν:/.test(c.input.summary));
    check(!!grouped && /Αγίων Κωνσταντίνου και Ελένης/.test(grouped.input.description), 'όσοι γιορτάζουν την ίδια μέρα μπαίνουν σε ένα γεγονός');
    check(creates.filter(c => !c.input.recurrenceData).every(c => /Γιώργος/.test(c.input.summary)), 'μόνο οι κινητές γιορτές μπαίνουν χωρίς ετήσια επανάληψη');
    check(/Όλα είναι ενημερωμένα/.test(await page.textContent('#calPlan')), 'μετά τον συγχρονισμό δεν εκκρεμεί τίποτα');

    await page.click('.tab[data-v=contacts]');
    await page.click('.c >> text=Κώστας Λαμπρόπουλος');
    await page.selectOption('#e-bd-d', '9'); await page.selectOption('#e-bd-m', '1');
    await page.click('#edSave');
    await page.waitForTimeout(3500);
    const after = (await page.evaluate(() => window.__calls)).slice(calls.length);
    check(after.length === 1 && after[0].tool === 'create_event' && /Κώστας Λ\./.test(after[0].input.summary), 'μετά από αλλαγή ενημερώνει μόνο ό,τι άλλαξε');

    await page.click('.tab[data-v=calendar]');
    await page.click('#icsBtn');
    await page.waitForTimeout(200);
    const saved = await page.evaluate(() => window.__saved);
    check(saved.length === 1 && /^BEGIN:VCALENDAR/.test(saved[0].data) && /TRIGGER:PT9H/.test(saved[0].data), 'φτιάχνει αρχείο .ics με ειδοποιήσεις');
    check(!errors.length, 'χωρίς σφάλματα σελίδας' + (errors.length ? ': ' + errors.join(' | ') : ''));
    await ctx.close();
  }

  await browser.close();
  console.log(failed ? `\n${failed} δοκιμές απέτυχαν` : '\nΌλες οι δοκιμές πέρασαν');
  process.exit(failed ? 1 : 0);
})();
