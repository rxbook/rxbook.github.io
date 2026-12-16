/* Schedule H1 drug detection.
   India's Drugs & Cosmetics Rules put certain drug substances under Schedule H1 —
   they can be sold only on a prescription that the chemist must KEEP, and every sale
   must be entered in a separate H1 register (drug name, quantity, patient & prescriber,
   kept 3 years). This module flags a product as H1 when its name is entered.

   IMPORTANT: this is a STARTER list for convenience, not legal advice. The shop is
   responsible for the register and must verify against the current Schedule H1 and
   edit the list (Settings → Schedule H1 drugs). Matching is by the active-ingredient
   name found inside the product name, plus a few common brands, plus anything the shop
   marks by hand. Brand-named products that contain no listed word must be marked once. */
'use strict';

/* Active substances in Schedule H1 (uppercase, matched as a word inside the product name). */
const H1_SUBSTANCES = [
  // Habit-forming / sedatives / opioids
  'ALPRAZOLAM', 'CHLORDIAZEPOXIDE', 'CLOBAZAM', 'CLONAZEPAM', 'DIAZEPAM', 'LORAZEPAM',
  'MIDAZOLAM', 'NITRAZEPAM', 'ZOLPIDEM', 'ZOPICLONE', 'ZALEPLON',
  'TRAMADOL', 'CODEINE', 'PENTAZOCINE', 'BUPRENORPHINE', 'DIPHENOXYLATE', 'TAPENTADOL',
  // Newer cephalosporins
  'CEFDINIR', 'CEFDITOREN', 'CEFEPIME', 'CEFETAMET', 'CEFIXIME', 'CEFOPERAZONE',
  'CEFOTAXIME', 'CEFPIROME', 'CEFPODOXIME', 'CEFTAZIDIME', 'CEFTIBUTEN', 'CEFTIZOXIME', 'CEFTRIAXONE',
  // Carbapenems / penems / monobactam
  'DORIPENEM', 'ERTAPENEM', 'FAROPENEM', 'IMIPENEM', 'MEROPENEM', 'AZTREONAM',
  // Newer fluoroquinolones
  'GATIFLOXACIN', 'GEMIFLOXACIN', 'LEVOFLOXACIN', 'MOXIFLOXACIN', 'SPARFLOXACIN', 'PRULIFLOXACIN',
  // Other antimicrobials
  'LINEZOLID', 'COLISTIN',
  // Anti-TB
  'CAPREOMYCIN', 'CLOFAZIMINE', 'CYCLOSERINE', 'ETHAMBUTOL', 'ETHIONAMIDE',
  'ISONIAZID', 'PYRAZINAMIDE', 'RIFABUTIN', 'RIFAMPICIN', 'RIFAMPIN', 'THIOACETAZONE',
  // Antidiabetic (added to H1 by later amendment)
  'GLIMEPIRIDE', 'GLICLAZIDE', 'GLIPIZIDE', 'GLIBENCLAMIDE', 'GLYBURIDE',
];

/* Common brand names that are Schedule H1 but whose name does not contain a listed substance. */
const H1_BRANDS = [
  'ALPRAX', 'RESTYL', 'ALZOLAM', 'TRIKA',            // alprazolam
  'ZOLFRESH', 'NITREST', 'ZOLDEM',                   // zolpidem
  'ZAPIZ', 'LONAZEP', 'CLONOTRIL', 'RIVOTRIL',       // clonazepam
  'VALIUM', 'CALMPOSE',                              // diazepam
  'ATIVAN', 'LOPEZ',                                 // lorazepam
  'ULTRACET', 'ACUVIN', 'DOMADOL', 'TRAMAZAC', 'URGENDOL', // tramadol
  'CHESTON CD', 'CODISTAR', 'COREX', 'PHENSEDYL', 'ASCORIL C', 'GRILINCTUS CD', // codeine
  'LOMOTIL',                                         // diphenoxylate
  'FORTWIN',                                         // pentazocine
];

const up = s => DB.normKey(s);
function custom() { try { return (DB.getSetting('h1Custom', []) || []).map(up); } catch (e) { return []; } }
function removed() { try { return new Set((DB.getSetting('h1Removed', []) || []).map(up)); } catch (e) { return new Set(); } }
function overrides() { try { return DB.getSetting('h1Over', {}) || {}; } catch (e) { return {}; } }

/* The full word list in force now = built-in (minus any the shop removed) + shop additions. */
function wordList() {
  const rm = removed();
  const base = H1_SUBSTANCES.concat(H1_BRANDS).filter(w => !rm.has(w));
  return [...new Set(base.concat(custom()))];
}

/* Does the product name contain a listed H1 word? Returns the matched word, or ''. */
function wordHit(name) {
  const n = ' ' + up(name).replace(/[^A-Z0-9]+/g, ' ') + ' ';
  for (const w of wordList()) { if (n.includes(' ' + w.replace(/[^A-Z0-9]+/g, ' ') + ' ') || n.includes(w)) return w; }
  return '';
}

/* Decide if an item is H1. The shop's manual choice (overrides) always wins. */
function detect(name) {
  const key = up(name);
  if (!key) return null;
  const ov = overrides();
  if (key in ov) return ov[key] ? { h1: true, why: 'marked by you' } : null;
  const w = wordHit(name);
  return w ? { h1: true, why: w } : null;
}
function isH1(name) { return !!detect(name); }

/* Mark / unmark one product by hand (remembered + applied to that exact name forever). */
async function setMark(name, val) {
  const key = up(name); if (!key) return;
  const ov = overrides(); ov[key] = !!val;
  await DB.setSetting('h1Over', ov);
}
async function clearMark(name) { const ov = overrides(); delete ov[up(name)]; await DB.setSetting('h1Over', ov); }

/* Editing the built-in list from Settings. */
async function addWord(w) { w = up(w); if (!w) return; const c = custom(); if (!c.includes(w)) { c.push(w); await DB.setSetting('h1Custom', c); } const rm = [...removed()]; if (rm.includes(w)) await DB.setSetting('h1Removed', rm.filter(x => x !== w)); }
async function removeWord(w) { w = up(w); const c = custom(); if (c.includes(w)) return DB.setSetting('h1Custom', c.filter(x => x !== w)); const rm = [...removed()]; if (!rm.includes(w)) { rm.push(w); await DB.setSetting('h1Removed', rm); } }

window.H1 = { detect, isH1, setMark, clearMark, addWord, removeWord, wordList, SUBSTANCES: H1_SUBSTANCES, BRANDS: H1_BRANDS };
