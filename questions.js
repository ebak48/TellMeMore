'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// TellMeMore — Question Bank v6 (board 5, 2026-12-16)
//   v6: the four abstract questions (q01 room, q02 stress, q03 after-time, q05 help) became
//       everyday scenes with new ids (q13 party, q14 plans fall apart, q15 after an evening,
//       q16 2am text); q07, q11 and q12 are unchanged and keep their ids. A changed question
//       always gets a new id, so bankOf can tell banks apart from the stored ids alone.
// TellMeMore — Question Bank v5 (board 4, 2026-12-15)
//   v5: q08 (duplicate of q02) and q10 (duplicate of q01) replaced by q11 (group) and q12
//       (disagreement); every option rewritten to be kind, distinct and a completion of its
//       question; signal mapping re-balanced by simulation (kurul-4/sinyal-dengesi.md).
//   Old answers keep scoring: each stored answer set is scored with the bank it was given
//   in (BANKS.v4, BANKS.v5 or BANKS.v6, see bankOf). Nothing in the database is rewritten.
//   v6 weights tuned by simulation (kurul-5/denge.md): every signal is primary in 7.0-10.1%
//   of all 16,384 unanimous patterns (v5: 5.1-11.1%).
// LOCKED DECISIONS APPLIED (2026-06-03):
//   LD-06: 7 structured questions + 1 optional text field (was 11)
//   LD-05: Unlock thresholds 1-2 / 3-4 / 5+ (was 1/3/8)
//   LD-04: Mode 'dating' (was 'romance')
//   Operating system: PRODUCT_DECISIONS.md governs all changes.
// ─────────────────────────────────────────────────────────────────────────────

const QUESTION_BANK_VERSION = 'v6';

// ── SIGNAL SYSTEM v2 ──────────────────────────────────────────────────────────
const SIGNALS = {
  quiet_authority: {
    label:'Quiet Authority', label_tr:'Sessiz Otorite',
    lines_en:['QUIET','AUTHORITY'], lines_tr:['SESSİZ','OTORİTE'],
    short:'Authority',
    high_text:"You don't need to raise your voice. Your certainty speaks before you do — and people feel it.",
    blind_spot:"People take their cue from you more than you think. One short word from you carries a lot.",
    icon:'◆'
  },
  soft_power: {
    label:'Soft Power', label_tr:'Yumuşak Güç',
    lines_en:['SOFT','POWER'], lines_tr:['YUMUŞAK','GÜÇ'],
    short:'Soft Power',
    high_text:"You change things without being obvious about it. You don't need force — you have something more durable.",
    blind_spot:"You change more minds than you notice. People often end up where you quietly nudged them.",
    icon:'◈'
  },
  social_gravity: {
    label:'Social Gravity', label_tr:'Sosyal Ağırlık',
    lines_en:['SOCIAL','GRAVITY'], lines_tr:['SOSYAL','AĞIRLIK'],
    short:'Gravity',
    high_text:"Rooms shift when you enter. Not because you demand it — because you generate it. That pull is not manufactured.",
    blind_spot:"You underestimate how much you are noticed — including when you are not there.",
    icon:'◉'
  },
  controlled_fire: {
    label:'Controlled Fire', label_tr:'Kontrollü Ateş',
    lines_en:['CONTROLLED','FIRE'], lines_tr:['KONTROLLÜ','ATEŞ'],
    short:'Fire',
    high_text:"There is real intensity in you that almost never fully surfaces. People sense the heat without seeing the flame. That restraint is part of the power.",
    blind_spot:"People who sense what's underneath are drawn to it — you may not know how often this is happening.",
    icon:'◇'
  },
  emotional_radar: {
    label:'Emotional Radar', label_tr:'Duygusal Radar',
    lines_en:['EMOTIONAL','RADAR'], lines_tr:['DUYGUSAL','RADAR'],
    short:'Radar',
    high_text:"You read people before they read themselves. That depth of attunement is unusual — and people feel safe being read by you.",
    blind_spot:"Your accuracy at reading others is higher than you think — and it shapes how people behave around you.",
    icon:'○'
  },
  rare_energy: {
    label:'Rare Energy', label_tr:'Nadir Enerji',
    lines_en:['RARE','ENERGY'], lines_tr:['NADİR','ENERJİ'],
    short:'Energy',
    high_text:"Something about you stays with people after you leave. That quality is not easily explained or easily replicated. It is not performance.",
    blind_spot:"The quality that makes you memorable tends to come through in short, specific moments — you may not notice them.",
    icon:'✦'
  },
  protective_force: {
    label:'Protective Force', label_tr:'Koruyucu Güç',
    lines_en:['PROTECTIVE','FORCE'], lines_tr:['KORUYUCU','GÜÇ'],
    short:'Protection',
    high_text:"People feel safe around you — not because you promise safety, but because you actually show up. That is a different thing entirely.",
    blind_spot:"People remember the times you showed up long after you have forgotten them.",
    icon:'△'
  },
  calm_magnet: {
    label:'Calm Magnet', label_tr:'Sakin Mıknatıs',
    lines_en:['CALM','MAGNET'], lines_tr:['SAKİN','MIKNATIS'],
    short:'Calm',
    high_text:"There is a quality to your presence that slows things down. People gravitate toward your steadiness — sometimes without knowing why.",
    blind_spot:"You are a reference point for others in ways you have probably never been told directly.",
    icon:'▽'
  },
  hard_to_read: {
    label:'Hard to Read', label_tr:'Okunması Zor',
    lines_en:['HARD','TO READ'], lines_tr:['OKUNMASI','ZOR'],
    short:'Mystery',
    high_text:"You are not easily decoded, and that is part of the pull. People stay curious about you long after they meet you.",
    blind_spot:"People think about you more than you realize. They fill the gaps with their own version of you.",
    icon:'◌'
  },
  dangerous_calm: {
    label:'Dangerous Calm', label_tr:'Tehlikeli Sakinlik',
    lines_en:['DANGEROUS','CALM'], lines_tr:['TEHLİKELİ','SAKİNLİK'],
    short:'Stillness',
    high_text:"Your stillness is not absence — it is contained intensity. The calm is real but it has weight. People sense what is underneath.",
    blind_spot:"Your composed exterior in difficult moments is more remarkable than you treat it — others notice it intensely.",
    icon:'◐'
  },
  selective_depth: {
    label:'Selective Depth', label_tr:'Seçici Derinlik',
    lines_en:['SELECTIVE','DEPTH'], lines_tr:['SEÇİCİ','DERİNLİK'],
    short:'Depth',
    high_text:"You don't hand yourself out to everyone. Those who reach the real you are few — and they know what they have.",
    blind_spot:"The people who have earned your real attention often don't know how selective that access actually is.",
    icon:'◎'
  },
  raw_warmth: {
    label:'Raw Warmth', label_tr:'Gerçek Sıcaklık',
    lines_en:['RAW','WARMTH'], lines_tr:['GERÇEK','SICAKLIK'],
    short:'Warmth',
    high_text:"Your care is not a performance. It is visible, specific, and real. People feel genuinely seen around you — and that is rare.",
    blind_spot:"Your care lands harder than you know. Specific moments of warmth you have forgotten are ones others still hold.",
    icon:'✧'
  }
};

// ── UNLOCK SYSTEM (LD-05) ─────────────────────────────────────────────────────
// State structure:
//   locked:         0 responses  → Invite state
//   first_signals:  1-2 responses → "Something keeps showing up."
//   emerging:       3-4 responses → Emerging signal shown
//   unlocked:       5+ responses  → Full result unlocked
const UNLOCK_THRESHOLDS = {
  first_signals: 3,   // panel round 1: never show any signal from 1-2 responses (a single answer would be readable)
  emerging:      4,
  unlocked:      5
};

// ── QUESTION BANK v4 (retired 2026-12-15, kept to score old answers) ─────────────
// Do not edit: every answer stored before v5 is scored with exactly these weights.
// 7 questions. Selected for maximum signal coverage + emotional immediacy.
// Completion target: 60–90 seconds.
// All mode: 'both' — same 7 questions for friends and dating.

const QUESTIONS_V4 = [
  {
    id: 'q01', mode: 'both', weight: 1.3,
    text: 'When this person enters a room, the atmosphere usually...',
    options: [
      { id: 'a', text: 'Shifts — people orient toward them without realizing it',        signals: { social_gravity: 3, quiet_authority: 1  } },
      { id: 'b', text: 'Stays the same — they blend in comfortably',                    signals: { hard_to_read: 1, selective_depth: 1    } },
      { id: 'c', text: 'Gets more energized — conversations pick up',                   signals: { rare_energy: 2, social_gravity: 1      } },
      { id: 'd', text: 'Gets lighter — there is a sense of ease',                       signals: { calm_magnet: 2, raw_warmth: 1          } }
    ]
  },
  {
    id: 'q02', mode: 'both', weight: 1.4,
    text: 'Under real pressure, this person becomes...',
    options: [
      { id: 'a', text: 'Quieter and more focused — the opposite of panicked',           signals: { dangerous_calm: 3, quiet_authority: 1  } },
      { id: 'b', text: 'Visibly stressed but they push through anyway',                 signals: { controlled_fire: 1, protective_force: 1 } },
      { id: 'c', text: 'The one who holds others together while absorbing the weight',  signals: { soft_power: 2, protective_force: 2     } },
      { id: 'd', text: 'Hard to read — you cannot tell how much it is affecting them',  signals: { hard_to_read: 2, dangerous_calm: 1     } }
    ]
  },
  {
    id: 'q03', mode: 'both', weight: 1.2,
    text: 'After spending real time with this person, you usually feel...',
    options: [
      { id: 'a', text: 'Energized — something about them stays with you',               signals: { rare_energy: 3, calm_magnet: 1         } },
      { id: 'b', text: 'Understood — like they actually saw you',                       signals: { emotional_radar: 3, raw_warmth: 1      } },
      { id: 'c', text: 'Calmer — like the noise around you turned down',                signals: { calm_magnet: 3, soft_power: 1          } },
      { id: 'd', text: 'Curious about them — like you want to know more',               signals: { hard_to_read: 2, selective_depth: 2    } }
    ]
  },
  {
    id: 'q05', mode: 'both', weight: 1.2,
    text: 'When someone close to them needs something, this person...',
    options: [
      { id: 'a', text: 'Shows up before being asked',                                   signals: { protective_force: 3, raw_warmth: 1     } },
      { id: 'b', text: 'Responds reliably when asked but does not anticipate',          signals: { selective_depth: 1, protective_force: 1 } },
      { id: 'c', text: 'Senses the need before being told and moves toward it',        signals: { emotional_radar: 2, protective_force: 2 } },
      { id: 'd', text: 'Gives space — shows care by not overwhelming',                  signals: { soft_power: 1, selective_depth: 2       } }
    ]
  },
  {
    id: 'q07', mode: 'both', weight: 1.1,
    text: 'The gap between what this person shows and who they really are is...',
    options: [
      { id: 'a', text: 'Small — what you see is consistently what you get',             signals: { raw_warmth: 2, selective_depth: -1     } },
      { id: 'b', text: 'Real — there is a private self most people never reach',        signals: { selective_depth: 3, hard_to_read: 1    } },
      { id: 'c', text: 'Large — you sense depth that rarely surfaces publicly',         signals: { dangerous_calm: 2, selective_depth: 2  } },
      { id: 'd', text: 'Inconsistent — different people get different versions',        signals: { hard_to_read: 2, soft_power: -1        } }
    ]
  },
  {
    id: 'q08', mode: 'both', weight: 1.3,
    text: 'When something goes seriously wrong, this person...',
    options: [
      { id: 'a', text: 'Becomes unnervingly steady — their calm in a crisis is real',  signals: { dangerous_calm: 3, quiet_authority: 1  } },
      { id: 'b', text: 'Gets intense — controlled but the pressure is visible',        signals: { controlled_fire: 3, quiet_authority: 1  } },
      { id: 'c', text: 'Takes care of others while quietly carrying the weight',       signals: { protective_force: 2, soft_power: 2      } },
      { id: 'd', text: 'Shows the stress — they do not perform stability',             signals: { raw_warmth: 1, selective_depth: -1       } }
    ]
  },
  {
    id: 'q10', mode: 'both', weight: 1.4,
    text: 'The effect this person has on the people around them is usually...',
    options: [
      { id: 'a', text: 'Gravitational — people adjust to their presence',              signals: { social_gravity: 3, quiet_authority: 1  } },
      { id: 'b', text: 'Warm — people feel safe and at ease',                          signals: { calm_magnet: 2, raw_warmth: 2          } },
      { id: 'c', text: 'Electric — hard to define but hard to ignore',                 signals: { rare_energy: 3, controlled_fire: 1     } },
      { id: 'd', text: 'Subtle — they shift rooms without being the loudest thing',    signals: { soft_power: 3, dangerous_calm: 1       } }
    ]
  }
];

// ── QUESTION BANK v5 (board 4) ────────────────────────────────────────────────
// Rules for every option: kind enough to screenshot, distinct from the other three,
// observable behaviour (friends judge what they see), under ~50 characters, plain B1-B2
// English (the first audience reads English as a second language), and a grammatical
// completion of the question, so "question + option" reads as one sentence (used by the
// "what your friends agree on" card). Primary weight 3 (or 2+2), at most one secondary 1.
// Weights are 1 for every question. Mapping tuned by simulation, see kurul-4.
const O = (id, text, signals) => ({ id, text, signals });
const QUESTIONS_V5 = [
  { id: 'q01', mode: 'both', weight: 1, text: 'When this person walks into a room, the room usually...', options: [
    O('a', 'Turns toward them, without anyone deciding to',   { social_gravity: 3, quiet_authority: 1 }),
    O('b', 'Stays relaxed. They never need the spotlight',     { selective_depth: 2, calm_magnet: 1 }),
    O('c', 'Wakes up. Conversations pick up',                  { rare_energy: 3, social_gravity: 1 }),
    O('d', 'Gets lighter. People relax',                       { calm_magnet: 3 })
  ]},
  { id: 'q02', mode: 'both', weight: 1, text: 'When things get really stressful, this person...', options: [
    O('a', 'Gets quieter and sharper',                         { dangerous_calm: 3, quiet_authority: 1 }),
    O('b', 'Gets intense, but stays in control',               { controlled_fire: 3, quiet_authority: 1 }),
    O('c', 'Holds everyone else together first',               { protective_force: 3, soft_power: 1 }),
    O('d', "Looks unbothered, even when it isn't easy",        { hard_to_read: 2, dangerous_calm: 2 })
  ]},
  { id: 'q03', mode: 'both', weight: 1, text: 'After real time with this person, you usually feel...', options: [
    O('a', 'Charged up. Something about them stays with you',  { rare_energy: 3, social_gravity: 1 }),
    O('b', 'Understood, like they really saw you',             { emotional_radar: 3, raw_warmth: 1 }),
    O('c', 'Calmer, like the noise turned down',               { calm_magnet: 3 }),
    O('d', 'Curious. You want to know more about them',        { hard_to_read: 2, selective_depth: 2 })
  ]},
  { id: 'q05', mode: 'both', weight: 1, text: 'When someone close to them needs help, this person...', options: [
    O('a', 'Is there before anyone asks',                      { protective_force: 2, raw_warmth: 2 }),
    O('b', 'Fixes it quietly and never mentions it again',     { soft_power: 3, calm_magnet: 1 }),
    O('c', 'Senses it before you say a word',                  { emotional_radar: 3 }),
    O('d', 'Gives space and cares without crowding',           { selective_depth: 2, calm_magnet: 1 })
  ]},
  { id: 'q07', mode: 'both', weight: 1, text: 'This person lets people see...', options: [
    O('a', 'All of it. What you see is what you get',          { raw_warmth: 3 }),
    O('b', 'The real them, but only once they trust you',      { selective_depth: 3, hard_to_read: 1 }),
    O('c', 'Only the calm part. The fire stays underneath',    { controlled_fire: 3, dangerous_calm: 1 }),
    O('d', "A different side, depending on who they're with",  { hard_to_read: 3, social_gravity: 1 })
  ]},
  { id: 'q11', mode: 'both', weight: 1, text: 'In a group, this person is usually the one who...', options: [
    O('a', 'Everyone asks before they decide',                 { quiet_authority: 3, social_gravity: 1 }),
    O('b', 'Pulls people together and gets plans moving',      { social_gravity: 3, rare_energy: 1 }),
    O('c', "Notices who's left out and brings them in",        { raw_warmth: 3 }),
    O('d', 'Keeps things calm when it gets messy',             { calm_magnet: 2, soft_power: 2, protective_force: 1 })
  ]},
  { id: 'q12', mode: 'both', weight: 1, text: 'When this person disagrees with you, they...', options: [
    O('a', 'Say it once, calmly, and it stays with you',       { quiet_authority: 3, soft_power: 1 }),
    O('b', 'Say it with real fire, then let it go',            { controlled_fire: 3 }),
    O('c', 'Ask questions until you change your own mind',     { soft_power: 3, emotional_radar: 1 }),
    O('d', 'Keep it to themselves until it really matters',    { selective_depth: 2, dangerous_calm: 2 })
  ]}
];

// ── QUESTION BANK v6 (board 5) ────────────────────────────────────────────────
// Same rules as v5, plus: a question is a scene a friend has actually been in (a party, plans
// falling apart, the ride home after an evening, a 2am text), so the answer is a memory, not
// an opinion. q07, q11 and q12 keep their v5 ids and wording; v6 may weigh their options
// differently (tuned by simulation), which is safe because a v6 set is recognised by q13-q16
// and scored with the v6 bank, a v5 set with the v5 bank. `join` is what goes between the
// question and the option in a statement.
const QUESTIONS_V6 = [
  { id: 'q13', mode: 'both', weight: 1, join: ', ', text: 'When this person shows up at a party...', options: [
    O('a', "Heads turn, even if they don't try",                { social_gravity: 3 }),
    O('b', 'The energy goes up a level',                        { rare_energy: 2, social_gravity: 2 }),
    O('c', 'People relax and get comfy',                        { calm_magnet: 3 }),
    O('d', 'They find their favourite people and stay there',   { selective_depth: 2 })
  ]},
  { id: 'q14', mode: 'both', weight: 1, text: 'When plans fall apart at the last minute, this person...', options: [
    O('a', 'Gets quieter and sharper',                          { dangerous_calm: 3, quiet_authority: 2 }),
    O('b', 'Gets fired up, but stays in control',               { controlled_fire: 2 }),
    O('c', 'Checks everyone else is okay first',                { protective_force: 2 }),
    O('d', "Looks totally chill. You'd never guess",            { hard_to_read: 2 })
  ]},
  { id: 'q15', mode: 'both', weight: 1, text: 'After a whole evening with this person, you go home feeling...', options: [
    O('a', 'Hyped. You keep replaying it',                      { rare_energy: 2, social_gravity: 1 }),
    O('b', 'Seen, like they really got you',                    { emotional_radar: 3, raw_warmth: 2 }),
    O('c', 'Calm, like the noise turned down',                  { calm_magnet: 2 }),
    O('d', "Curious. You still haven't figured them out",       { hard_to_read: 3 })
  ]},
  { id: 'q16', mode: 'both', weight: 1, text: 'When a friend texts this person at 2am with a problem, they...', options: [
    O('a', 'Call straight away',                                { protective_force: 2 }),
    O('b', 'Quietly sort it out and never bring it up',         { soft_power: 3, calm_magnet: 1 }),
    O('c', 'Knew something was off before the text',            { emotional_radar: 3 }),
    O('d', 'Send the right words, then give space',             { selective_depth: 3, calm_magnet: 1 })
  ]},
  { id: 'q07', mode: 'both', weight: 1, text: 'This person lets people see...', options: [
    O('a', 'All of it. What you see is what you get',          { raw_warmth: 3 }),
    O('b', 'The real them, but only once they trust you',      { selective_depth: 2 }),
    O('c', 'Only the calm part. The fire stays underneath',    { controlled_fire: 3, dangerous_calm: 2 }),
    O('d', "A different side, depending on who they're with",  { hard_to_read: 3, social_gravity: 1 })
  ]},
  { id: 'q11', mode: 'both', weight: 1, text: 'In a group, this person is usually the one who...', options: [
    O('a', 'Everyone asks before they decide',                 { quiet_authority: 3, social_gravity: 1 }),
    O('b', 'Pulls people together and gets plans moving',      { social_gravity: 3, rare_energy: 1 }),
    O('c', "Notices who's left out and brings them in",        { raw_warmth: 3 }),
    O('d', 'Keeps things calm when it gets messy',             { calm_magnet: 2, soft_power: 2, protective_force: 1 })
  ]},
  { id: 'q12', mode: 'both', weight: 1, text: 'When this person disagrees with you, they...', options: [
    O('a', 'Say it once, calmly, and it stays with you',       { quiet_authority: 3 }),
    O('b', 'Say it with real fire, then let it go',            { controlled_fire: 3 }),
    O('c', 'Ask questions until you change your own mind',     { soft_power: 3, emotional_radar: 1 }),
    O('d', 'Keep it to themselves until it really matters',    { selective_depth: 2, dangerous_calm: 1 })
  ]}
];

const BANKS = { v4: QUESTIONS_V4, v5: QUESTIONS_V5, v6: QUESTIONS_V6 };
const QUESTIONS = QUESTIONS_V6; // the bank new answers are given in
// Banks whose every option is kind enough to quote back (v4 had options that were not).
const KIND_BANKS = ['v6', 'v5'];
function questionById(id) {
  for (const b of KIND_BANKS) { const q = BANKS[b].find(x => x.id === id); if (q) return q; }
  return null;
}

// Which bank a stored answer set belongs to, from its question ids alone (a set needs 6 of 7
// answers): every v6 set has at least three of q13-q16; every v5 set has q11 or q12 and none
// of q13-q16; every v4 set has q08 or q10. Exact for every row ever written; no migration.
const V6_ONLY = new Set(['q13', 'q14', 'q15', 'q16']);
const V5_ONLY = new Set(['q11', 'q12']);
function bankOf(answers) {
  const ks = Object.keys(answers || {});
  if (ks.some(k => V6_ONLY.has(k))) return 'v6';
  if (ks.some(k => V5_ONLY.has(k))) return 'v5';
  return 'v4';
}

// ── RESULT ENGINE v5 ──────────────────────────────────────────────────────────

function getQuestionsForMode() {
  return QUESTIONS; // all 7 questions work for both modes (LD-04)
}

// Per-signal range for one response in a bank: best, worst and average (all options equally
// likely). Scores are measured as distance from the average, so a signal that simply appears
// in many options cannot win by default (panel round 1).
function rangeFor(questions) {
  const r = {};
  for (const k of Object.keys(SIGNALS)) r[k] = { max: 0, min: 0, avg: 0 };
  for (const q of questions) {
    const w = q.weight || 1;
    for (const k of Object.keys(r)) {
      const vals = q.options.map(o => ((o.signals || {})[k] || 0) * w);
      r[k].max += Math.max(...vals);
      r[k].min += Math.min(...vals);
      r[k].avg += vals.reduce((a, b) => a + b, 0) / vals.length;
    }
  }
  return r;
}
const RANGES = { v4: rangeFor(QUESTIONS_V4), v5: rangeFor(QUESTIONS_V5), v6: rangeFor(QUESTIONS_V6) };
const SIGNAL_RANGE = RANGES.v6;

function parseAnswers(row) {
  try { return typeof row.answers === 'string' ? JSON.parse(row.answers) : row.answers; }
  catch { return null; }
}

function computeResult(responseRows) {
  const keys = Object.keys(SIGNALS);
  const sums = {}; const cnts = {};
  keys.forEach(k => { sums[k] = 0; cnts[k] = 0; });
  // Range totals over the rows actually scored, each row with its own bank's range.
  const rmax = {}, rmin = {}, ravg = {};
  keys.forEach(k => { rmax[k] = 0; rmin[k] = 0; ravg[k] = 0; });
  const banksSeen = new Set();

  for (const row of responseRows) {
    const answers = parseAnswers(row);
    if (!answers || typeof answers !== 'object') continue;
    const bank = bankOf(answers); banksSeen.add(bank);
    const qs = BANKS[bank], rg = RANGES[bank];
    for (const k of keys) { rmax[k] += rg[k].max; rmin[k] += rg[k].min; ravg[k] += rg[k].avg; }
    for (const [qid, optId] of Object.entries(answers)) {
      const q = qs.find(x => x.id === qid);
      if (!q) continue;
      const opt = q.options.find(o => o.id === optId);
      if (!opt || !opt.signals) continue;
      const w = q.weight || 1;
      for (const [sig, weight] of Object.entries(opt.signals)) {
        if (sums[sig] !== undefined) { sums[sig] += weight * w; cnts[sig] += w; }
      }
    }
  }

  const nValid = responseRows.length || 1;
  const single = banksSeen.size <= 1 ? RANGES[[...banksSeen][0] || 'v6'] : null;
  const normalized = {};
  for (const k of keys) {
    let v = null;
    if (cnts[k] > 0) {
      if (single) {
        // One bank (every profile so far): exactly the v4 engine's arithmetic.
        const { max, min, avg } = single[k];
        const mean = sums[k] / nValid;
        v = mean >= avg ? (max > avg ? (mean - avg) / (max - avg) : 0)
                        : (avg > min ? -(avg - mean) / (avg - min) : 0);
      } else {
        // Old and new answers in one round: each row is measured against its own bank.
        const s = sums[k], max = rmax[k], min = rmin[k], avg = ravg[k];
        v = s >= avg ? (max > avg ? (s - avg) / (max - avg) : 0)
                     : (avg > min ? -(avg - s) / (avg - min) : 0);
      }
      v = Math.max(-1, Math.min(1, v));
    }
    normalized[k] = v;
  }

  const ranked = keys
    .filter(k => normalized[k] !== null)
    .sort((a, b) => normalized[b] - normalized[a]); // strongest above average first

  const n    = responseRows.length;
  const tier = getTier(n);

  // Panel round 3: every card uses the signal's strength text. There is no "low" text any
  // more (it read as a verdict on a person). The blind spot is the weakest signal, framed as
  // a strength the person underplays (blind_spot text).
  function sig(k) {
    if (!k || normalized[k] === null) return null;
    const s = SIGNALS[k];
    const score = normalized[k];
    return {
      signal: k, score,
      label: s.label, label_tr: s.label_tr,
      lines_en: s.lines_en, lines_tr: s.lines_tr,
      icon: s.icon,
      text: s.high_text
    };
  }
  // Secondary and tertiary are shown only when friends see them above average.
  const positive = k => { const x = sig(k); return x && x.score >= 0 ? x : null; };

  const blindSpotKey = [...ranked].reverse().find(k => normalized[k] !== null && normalized[k] < -0.3);
  const blindSpot = tier === 'unlocked' && blindSpotKey ? { ...sig(blindSpotKey), text: SIGNALS[blindSpotKey].blind_spot } : null;

  return {
    tier, responseCount: n,
    thresholds: UNLOCK_THRESHOLDS,
    nextUnlock: getNextThreshold(tier),
    signals: normalized, ranked,
    primary:   sig(ranked[0]),
    secondary: positive(ranked[1]),
    tertiary:  positive(ranked[2]),
    blindSpot
  };
}

// ── WHAT YOUR FRIENDS AGREE ON (board 4, feature 3) ──────────────────────────
// From a fixed set of rows (the first 5 answers of a round, see server.js), the statements
// that at least 3 of them AND a majority picked, as "question + option" sentences. Only v5 and
// v6 answers count (every option there is written to be kind; some v4 options were not). No
// counts are returned, so "3 of 5" and "5 of 5" look the same. At most 3 statements.
const AGREE_MIN = 3;
// Ties go to question order: the order of the bank most of these answers used, then the
// other kind bank's remaining questions (so a v5-only round reads exactly as it did in v5).
function agreeOrder(counts) {
  const first = (counts.v5 || 0) > (counts.v6 || 0) ? 'v5' : 'v6';
  const second = first === 'v6' ? 'v5' : 'v6';
  return [...BANKS[first], ...BANKS[second].filter(q => !BANKS[first].some(x => x.id === q.id))];
}
function agreement(rows, name) {
  const votes = new Map(); const counts = {}; let n = 0;
  for (const row of rows) {
    const a = parseAnswers(row);
    const b = a && bankOf(a);
    if (!a || !KIND_BANKS.includes(b)) continue;
    n++; counts[b] = (counts[b] || 0) + 1;
    for (const [qid, opt] of Object.entries(a)) votes.set(qid + ':' + opt, (votes.get(qid + ':' + opt) || 0) + 1);
  }
  const out = [];
  agreeOrder(counts).forEach((q, qi) => {
    for (const o of q.options) {
      const v = votes.get(q.id + ':' + o.id) || 0;
      if (v >= AGREE_MIN && v * 2 > n) out.push({ q: q.id, o: o.id, v, qi, text: statement(q, o, name) });
    }
  });
  out.sort((x, y) => y.v - x.v || x.qi - y.qi);
  return out.slice(0, 3).map(({ q, o, text }) => ({ q, o, text }));
}
// "When this person walks into a room, the room usually..." + "Turns toward them" ->
// "When Ayşe walks into a room, the room usually turns toward them."
function statement(q, o, name) {
  // The name stays exactly as typed: no case change (Turkish i/İ would go wrong, and it is theirs).
  const who = name || 'this person';
  const stem = q.text.replace(/\.\.\.$/, '').replace(/this person/i, m => (m[0] === 'T' && !name) ? capFirst(who) : who);
  let opt = o.text;
  if (!/^I\b/.test(opt)) opt = opt.charAt(0).toLowerCase() + opt.slice(1);
  return `${stem}${q.join || ' '}${opt}.`.replace(/\s+/g, ' ');
}
function capFirst(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

// LD-05: Tiers map to unlock states
function getTier(n) {
  if (n >= UNLOCK_THRESHOLDS.unlocked)      return 'unlocked';
  if (n >= UNLOCK_THRESHOLDS.emerging)      return 'emerging';
  if (n >= UNLOCK_THRESHOLDS.first_signals) return 'first_signals';
  return 'locked';
}

function getNextThreshold(tier) {
  return ({
    locked:        UNLOCK_THRESHOLDS.first_signals,
    first_signals: UNLOCK_THRESHOLDS.emerging,
    emerging:      UNLOCK_THRESHOLDS.unlocked,
    unlocked:      null
  })[tier] ?? null;
}

function coverageReport() {
  const total  = QUESTIONS.length;
  const mapped = QUESTIONS.filter(q =>
    q.options && q.options.every(o => o.signals && Object.keys(o.signals).length > 0)
  ).length;
  return {
    total, mapped,
    unmapped: QUESTIONS.filter(q =>
      !q.options || q.options.some(o => !o.signals || Object.keys(o.signals).length === 0)
    ).map(q => q.id),
    coverage: `${((mapped/total)*100).toFixed(0)}%`,
    signals: Object.keys(SIGNALS),
    signalCount: Object.keys(SIGNALS).length,
    version: QUESTION_BANK_VERSION
  };
}

function credibilityTest() {
  const qs = QUESTIONS;
  const fakeResponses = [
    ...Array(4).fill(null).map(() => ({
      answers: JSON.stringify(Object.fromEntries(qs.map(q => [q.id, q.options[0].id])))
    })),
    ...Array(2).fill(null).map(() => ({
      answers: JSON.stringify(Object.fromEntries(qs.map((q, i) => [q.id, q.options[i%4].id])))
    }))
  ];
  const r = computeResult(fakeResponses);
  return [{
    responseCount: r.responseCount, tier: r.tier,
    primary: r.primary ? `${r.primary.label} (${r.primary.score.toFixed(2)})` : 'none',
    secondary: r.secondary ? `${r.secondary.label} (${r.secondary.score.toFixed(2)})` : 'none',
    signalCount: r.ranked.length
  }];
}

module.exports = {
  QUESTIONS, SIGNALS, UNLOCK_THRESHOLDS, QUESTION_BANK_VERSION,
  BANKS, bankOf, agreement, statement, questionById, SIGNAL_RANGE,
  getQuestionsForMode, computeResult, getTier, getNextThreshold,
  coverageReport, credibilityTest
};
