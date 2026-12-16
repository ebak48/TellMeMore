'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// TellMeMore — Server v4
// LOCKED DECISIONS APPLIED (2026-06-03):
//   LD-04: Mode validation: ['friends','dating'] — not 'romance'
//   LD-05: OG card threshold: final at n>=5, emerging at 1-4
//   LD-08: OG states: invite(0) / emerging(1-4) / final(5+)
//   Operating system: PRODUCT_DECISIONS.md governs all changes.
// Zero npm deps. Node.js 22+, node:sqlite.
// ─────────────────────────────────────────────────────────────────────────────

const http   = require('node:http');
const https  = require('node:https');
const crypto = require('node:crypto');
const fs     = require('node:fs');
const path   = require('node:path');
const url    = require('node:url');

const { initDb }   = require('./migrations.js');
const { generateOgCard } = require('./og_generator.js');
const {
  computeResult, getQuestionsForMode, SIGNALS,
  UNLOCK_THRESHOLDS, QUESTION_BANK_VERSION,
  BANKS, agreement, statement, questionById,
  coverageReport, credibilityTest
} = require('./questions.js');

const PORT       = parseInt(process.env.PORT || '3000', 10);
const BASE_URL   = (process.env.BASE_URL || 'https://tellmemore-production.up.railway.app').replace(/\/$/, '');
const ADMIN_PASS = process.env.ADMIN_PASS || null; // no default: /admin stays closed until ADMIN_PASS is set
const APP_HTML   = path.join(__dirname, 'app.html');
const MAIL_DOMAIN = process.env.MAIL_DOMAIN || 'tellmemore.live';
const PRIVACY_EMAIL = `privacy@${MAIL_DOMAIN}`;
const IP_SALT    = process.env.IP_SALT || crypto.randomBytes(16).toString('hex');

let db;
try {
  db = initDb();
} catch (e) {
  console.error('[FATAL] Database initialization failed:', e);
}

// ── HELPERS ───────────────────────────────────────────────────────────────────
function esc(s) {
  return String(s || '')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#x27;').replace(/\//g,'&#x2F;');
}
function sanitize(s, max=500) {
  return typeof s==='string' ? s.replace(/<[^>]*>/g,'').replace(/[^\S ]/g,' ').trim().slice(0,max) : '';
}
function uid()    { return crypto.randomBytes(16).toString('hex'); }
function tok()    { return crypto.randomBytes(32).toString('hex'); }
function hashIp(ip){ return crypto.createHash('sha256').update(ip+IP_SALT).digest('hex').slice(0,16); }
function slugify(n){ return n.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,40)+'-'+crypto.randomBytes(3).toString('hex'); }
function shareId() { return crypto.randomBytes(6).toString('hex'); }

// ── MODE NORMALIZATION (v4.2 — P1) ───────────────────────────────────────────
// Normalizes any mode string read from DB to a valid MVP mode.
// Rule (from PRODUCT_DECISIONS.md LD-04 + CR-002):
//   romance → dating   (old DB records, backward compat)
//   dating  → dating
//   friends → friends
//   social  → friends
//   unknown → friends  (safe default)
// Applied everywhere profile.mode is read for display, result, or OG logic.
// NOT applied on write — profiles are inserted with validated mode already.
function normalizeMode(m) {
  if (m === 'dating' || m === 'romance') return 'dating';
  return 'friends';
}

// ── ANSWER VALIDATION ─────────────────────────────────────────────────────────
// Keeps only known question ids and option ids. Used for responses and for the
// owner's own guess. Returns {safe, answered} or {error}.
const MIN_ANSWERS = 6; // v4.2 P3: a completed set needs at least 6 of 7 answers
function validateAnswers(questions, raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return {error:'Invalid answers format.'};
  const safe={};let answered=0;
  for(const[qid,optId]of Object.entries(raw)){
    const q=questions.find(x=>x.id===sanitize(qid,10));if(!q||safe[q.id])continue;
    const o=q.options.find(o=>o.id===sanitize(String(optId),5));if(!o)continue;
    safe[q.id]=o.id;answered++;
  }
  if(answered<MIN_ANSWERS)return {error:'Please answer at least 6 questions.',safe,answered};
  return {safe,answered};
}
// Current bank first. A page opened before a bank change still sends a complete older set
// (v5, or v4 before that): accept it too, stored as given; computeResult scores each set
// with its own bank (bankOf), so an old answer never gets re-read through new wording.
function validateAnyBank(questions, raw){
  const va=validateAnswers(questions, raw);
  if(!va.error)return va;
  for(const v of ['v5','v4']){
    if(!BANKS[v]||BANKS[v]===questions)continue;
    const old=validateAnswers(BANKS[v], raw);
    if(!old.error)return old;
  }
  return va;
}

// ── WHAT YOUR FRIENDS AGREE ON ───────────────────────────────────────────────
// One snapshot per round: the first 5 visible answers of the round, taken once (when the 5th
// arrives, or on the first results read for older profiles) and never recomputed in that
// round. Hiding answers later therefore can't be used to learn one person's answers by
// watching the card change; if one of the 5 is hidden, the card is withdrawn for the round.
const AGREE_N = 5;
function agreeSnapshot(profile){
  const r=curRound(profile);
  let snap=null; try{ snap=JSON.parse(profile.agree_snapshot||'null'); }catch{}
  if(!snap||snap.round!==r){
    const rows=db.prepare('SELECT id,answers FROM responses WHERE profile_id=? AND round=? AND hidden=0 ORDER BY created_at LIMIT ?').all(profile.id,r,AGREE_N);
    if(rows.length<AGREE_N)return null;
    snap={round:r,ids:rows.map(x=>x.id),items:agreement(rows).map(x=>({q:x.q,o:x.o}))};
    db.prepare('UPDATE profiles SET agree_snapshot=? WHERE id=?').run(JSON.stringify(snap),profile.id);
    profile.agree_snapshot=JSON.stringify(snap);
  }
  return snap;
}
function agreeFor(profile){
  const snap=agreeSnapshot(profile); if(!snap)return null;
  const ph=snap.ids.map(()=>'?').join(',');
  const hiddenN=db.prepare(`SELECT COUNT(*) AS n FROM responses WHERE id IN (${ph}) AND hidden=1`).get(...snap.ids).n;
  if(hiddenN>0)return {withdrawn:true,items:[]};
  const items=[];
  for(const it of snap.items){
    const q=questionById(it.q); const o=q&&q.options.find(x=>x.id===it.o);
    if(q&&o)items.push({text:statement(q,o,profile.name)});
  }
  return {withdrawn:false,items};
}
// The owner's guess about themselves, as the same kind of read friends produce.
// Computed only from the owner's own answers; never mixed with responses.
function selfReadFor(profile){
  if(!profile||!profile.self_answers)return null;
  try{ const p=computeResult([{answers:profile.self_answers}]).primary; return p||null; }catch{ return null; }
}

// ── ROUNDS ───────────────────────────────────────────────────────────────────
// A profile collects answers in rounds. Everything the owner or the public can see (results,
// counts, preview images, notifications, the self-guess lock, hiding) reads only the current
// round, so the 3-answer floor holds per round and rounds are never combined.
const ROUND_DAYS = 7, MAX_ROUNDS = 12;
function curRound(p){ return (p && p.round) || 1; }
function roundRows(profileId, round, cols='answers'){
  return db.prepare(`SELECT ${cols} FROM responses WHERE profile_id=? AND round=? AND hidden=0 ORDER BY created_at`).all(profileId, round);
}
function roundCount(profileId, round){
  return db.prepare('SELECT COUNT(*) AS n FROM responses WHERE profile_id=? AND round=? AND hidden=0').get(profileId, round).n;
}
function roundEligibleAt(p){
  if(curRound(p)>=MAX_ROUNDS)return null;
  return (p.round_started_at||p.created_at)+ROUND_DAYS*864e5;
}
function pastRoundsOf(p){
  try{ const a=JSON.parse(p.past_rounds||'[]'); return Array.isArray(a)?a:[]; }catch{ return []; }
}

// ── IN-MEMORY RATE LIMITER ────────────────────────────────────────────────────
const _rl = new Map();
setInterval(()=>{ const now=Date.now(); for(const[k,r]of _rl) if(now>r.reset+120000)_rl.delete(k); },300000);
function rateLimit(key,max,windowMs){
  const now=Date.now(); let r=_rl.get(key);
  if(!r||now>r.reset){r={n:0,reset:now+windowMs};_rl.set(key,r);} r.n++;
  return r.n<=max;
}

// ── SESSION ───────────────────────────────────────────────────────────────────
function getSession(req){const c=req.headers.cookie||'';const m=c.match(/tmm_session=([a-f0-9]{64})/);return m?m[1]:null;}
const SECURE_COOKIE = BASE_URL.startsWith('https://') ? '; Secure' : '';
function setSessionCookie(res,t,days=30){
  res.setHeader('Set-Cookie',`tmm_session=${t}; Path=/; Expires=${new Date(Date.now()+days*864e5).toUTCString()}; HttpOnly; SameSite=Lax${SECURE_COOKIE}`);
}
function clearCookie(res){res.setHeader('Set-Cookie',`tmm_session=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${SECURE_COOKIE}`);}
function validateSession(t){
  if(!t)return null;
  const r=db.prepare('SELECT user_id,profile_id FROM owner_sessions WHERE token=? AND expires_at>?').get(t,Date.now());
  return r?{userId:r.user_id,profileId:r.profile_id}:null;
}

// ── EMAIL (Resend or alpha log) ───────────────────────────────────────────────
async function sendMagicEmail(email, magicUrl) {
  if(!process.env.RESEND_API_KEY){ console.log(`[AUTH] Magic link → ${email}: ${magicUrl}`); return false; }
  const body=JSON.stringify({from:`TellMeMore <noreply@${MAIL_DOMAIN}>`,to:[email],
    subject:'Your TellMeMore results link',
    html:`<p style="font-family:monospace">Click to return to your results:</p>
          <a href="${magicUrl}" style="font-family:monospace">${magicUrl}</a>
          <p style="font-family:monospace;color:#888;font-size:12px">Link expires in 24 hours. Do not share it.</p>`});
  return new Promise(resolve=>{
    const req=https.request({hostname:'api.resend.com',path:'/emails',method:'POST',
      headers:{'Authorization':`Bearer ${process.env.RESEND_API_KEY}`,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}
    },res=>{let d='';res.on('data',c=>d+=c);res.on('end',()=>resolve(res.statusCode<300));});
    req.on('error',()=>resolve(false));req.write(body);req.end();
  });
}

// Owner notification when a response milestone is reached. Fire-and-forget.
const NOTIFY_AT = new Set([3,4,5,10,25,50]);
function notifySig(userId){ return crypto.createHmac('sha256',IP_SALT).update('notify:'+userId).digest('hex').slice(0,24); }
function sendEmail(to, subject, html){
  if(!process.env.RESEND_API_KEY){
    // Alpha mode: no email is sent. The operator reads the links (login links included) here.
    console.log(`[MAIL] → ${to}: ${subject}`);
    const links=[...String(html).matchAll(/href="([^"]+)"/g)].map(m=>m[1]);
    if(links.length)console.log(`[MAIL-LINKS] → ${to} | ${subject} | ${links.join(' ')}`);
    return Promise.resolve(false);
  }
  const body=JSON.stringify({from:`TellMeMore <noreply@${MAIL_DOMAIN}>`,to:[to],subject,html});
  return new Promise(resolve=>{
    const req=https.request({hostname:'api.resend.com',path:'/emails',method:'POST',
      headers:{'Authorization':`Bearer ${process.env.RESEND_API_KEY}`,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}
    },res=>{res.resume();res.on('end',()=>resolve(res.statusCode<300));});
    req.on('error',()=>resolve(false));req.write(body);req.end();
  });
}
// One-tap login link for emails we send. Single-use, expires after `hours`. Unlike a requested
// magic link it does not cancel the owner's other open links (the welcome email and a later
// notification can both work). Never returned by the API: it goes only into an email
// (or the server log when RESEND_API_KEY is not set).
function loginLink(userId, profileId, hours){
  const t=tok();
  db.prepare('INSERT INTO magic_tokens(token,user_id,profile_id,expires_at,used)VALUES(?,?,?,?,0)').run(t,userId,profileId||null,Date.now()+hours*3600000);
  return `${BASE_URL}/api/auth/verify?token=${t}`;
}
function offLink(userId){ return `${BASE_URL}/api/notify/off?u=${encodeURIComponent(userId)}&s=${notifySig(userId)}`; }
const MAIL_P='<p style="color:#888;font-size:12px">';
function sendWelcome(user, email, profileId, shareUrl){
  const html=`<div style="font-family:monospace;line-height:1.6">
    <p>Friends answer here: <a href="${shareUrl}">${shareUrl}</a></p>
    <p>Your results (tap to open, works for 72 hours): <a href="${loginLink(user.id,profileId,72)}">Open my results</a></p>
    <p>We email you when 3, 4 and 5 friends have answered.</p>
    ${MAIL_P}<a href="${offLink(user.id)}">Stop these emails</a>.</p></div>`;
  sendEmail(email,'Your TellMeMore link',html).catch(()=>{});
}

function notifyOwner(profile, count){
  if(!NOTIFY_AT.has(count)||!profile.user_id)return;
  const u=db.prepare('SELECT id,email,notify FROM users WHERE id=?').get(profile.user_id);
  if(!u||!u.email||u.notify===0)return;
  const T=UNLOCK_THRESHOLDS;
  const what = count===T.first_signals ? 'Your first signal is ready.'
             : count===T.emerging      ? 'Your primary signal is now fully revealed.'
             : count===T.unlocked      ? 'Your full result and blind spot are unlocked.'
             : `${count} people have answered.`;
  const off=offLink(u.id);
  const html=`<div style="font-family:monospace;line-height:1.6">
    <p>${count} people answered about you on TellMeMore${curRound(profile)>1?` (round ${curRound(profile)})`:''}. ${what}</p>
    <p><a href="${loginLink(u.id,profile.id,72)}">See your results</a> (tap to open, works for 72 hours)</p>
    <p style="color:#888;font-size:12px">You get this at 3, 4, 5, 10, 25 and 50 answers. <a href="${off}">Stop these emails</a>.</p></div>`;
  sendEmail(u.email,`${count} people answered about you`,html).catch(()=>{});
  track('owner_notified',{profileId:profile.id,metadata:{count}});
}

// "Your story expired" nudge. Instagram stories last 24 hours, so answers stop when the story
// does. One email per profile, ever, 26–32 hours after it was created, if fewer than 3 people
// have answered. profiles.nudged_at is claimed before sending, so a restart or a second
// server never sends it twice. Respects the notification opt-out.
const NUDGE_INTERVAL_MS = Math.max(100, parseInt(process.env.NUDGE_INTERVAL_MS || String(30*60e3), 10) || 30*60e3);
function nudgeStuckProfiles(now=Date.now()){
  if(!db)return 0;
  let sent=0;
  try{
    const H=3600000;
    const rows=db.prepare(`SELECT p.id,p.user_id,p.round,u.email FROM profiles p JOIN users u ON u.id=p.user_id
      WHERE p.nudged_at IS NULL AND p.created_at<=? AND p.created_at>=? AND COALESCE(u.notify,1)<>0`).all(now-26*H,now-32*H);
    for(const p of rows){
      const n=roundCount(p.id,curRound(p));
      if(n>=UNLOCK_THRESHOLDS.first_signals||!p.email)continue;
      if(db.prepare('UPDATE profiles SET nudged_at=? WHERE id=? AND nudged_at IS NULL').run(now,p.id).changes!==1)continue;
      const left=UNLOCK_THRESHOLDS.first_signals-n;
      const subject=n===0?'Your story expired. Post it again?':`${n} answered. ${left} more unlocks your first signal`;
      const html=`<div style="font-family:monospace;line-height:1.6">
    <p>Instagram stories last 24 hours, so answers stop when it expires. Post it again: <a href="${loginLink(p.user_id,p.id,72)}">Open my link</a></p>
    ${MAIL_P}<a href="${offLink(p.user_id)}">Stop these emails</a>.</p></div>`;
      sendEmail(p.email,subject,html).catch(()=>{});
      track('owner_nudged',{profileId:p.id,metadata:{count:n}});
      sent++;
    }
  }catch(e){console.error('[NUDGE]',e.message);}
  return sent;
}
// "A week later" email: once per round, when a new round can first be started
// (≥5 visible answers in the current round and 7 days since it began). Respects the opt-out.
function nudgeRoundEligible(now=Date.now()){
  if(!db)return 0;
  let sent=0;
  try{
    const rows=db.prepare(`SELECT p.id,p.user_id,p.round,u.email FROM profiles p JOIN users u ON u.id=p.user_id
      WHERE COALESCE(p.round_nudged,0)<COALESCE(p.round,1) AND COALESCE(p.round,1)<? AND COALESCE(p.round_started_at,p.created_at)<=?
      AND COALESCE(u.notify,1)<>0`).all(MAX_ROUNDS,now-ROUND_DAYS*864e5);
    for(const p of rows){
      const r=curRound(p);
      const rr=roundRows(p.id,r);
      if(rr.length<UNLOCK_THRESHOLDS.unlocked||!p.email)continue;
      const prim=computeResult(rr).primary; if(!prim)continue;
      if(db.prepare('UPDATE profiles SET round_nudged=? WHERE id=? AND COALESCE(round_nudged,0)<?').run(r,p.id,r).changes!==1)continue;
      const html=`<div style="font-family:monospace;line-height:1.6">
    <p>A week ago your friends saw you as ${esc(prim.label)}. Ask again: has anything changed? Round ${r+1} starts at 0 answers, same link.</p>
    <p><a href="${loginLink(p.user_id,p.id,72)}">Open my results</a> (tap to open, works for 72 hours)</p>
    ${MAIL_P}<a href="${offLink(p.user_id)}">Stop these emails</a>.</p></div>`;
      sendEmail(p.email,`A week later: do your friends still see you as ${prim.label}?`,html).catch(()=>{});
      track('round_nudged',{profileId:p.id,metadata:{round:r}});
      sent++;
    }
  }catch(e){console.error('[ROUND-NUDGE]',e.message);}
  return sent;
}
setInterval(()=>{ nudgeStuckProfiles(); nudgeRoundEligible(); },NUDGE_INTERVAL_MS).unref();

// ── ANALYTICS ─────────────────────────────────────────────────────────────────
function track(event,fields={}){
  try{
    db.prepare('INSERT INTO analytics(id,event,profile_id,session_id,user_id,language,platform,metadata,created_at)VALUES(?,?,?,?,?,?,?,?,?)').run(
      uid(),event,
      sanitize(fields.profileId||'',40)||null,
      sanitize(fields.sessionId||'',40)||null,
      sanitize(fields.userId||'',40)||null,
      sanitize(fields.language||'',10),
      sanitize(fields.platform||'',100),
      fields.metadata?JSON.stringify(fields.metadata):null,
      Date.now()
    );
  }catch(e){console.error('[TRACK]',e.message);}
}

// ── OG META ───────────────────────────────────────────────────────────────────
// PNG preview images (WhatsApp, Instagram and iMessage do not show SVG).
// Pre-rendered in og/ (scripts/build-og.py): default, invite and one per signal.
const OG_DIR = path.join(__dirname,'og');
// Icon set (public/, built by scripts/build-icons.py) and the optional story art (brand/).
// path -> [file relative to the app dir, content type, cache seconds]. A missing file is a 404.
const STATIC_FILES = {
  '/favicon.svg':          ['public/favicon.svg','image/svg+xml',86400],
  '/favicon-32.png':       ['public/favicon-32.png','image/png',86400],
  '/favicon-16.png':       ['public/favicon-16.png','image/png',86400],
  '/apple-touch-icon.png': ['public/apple-touch-icon.png','image/png',86400],
  '/icon-192.png':         ['public/icon-192.png','image/png',86400],
  '/icon-512.png':         ['public/icon-512.png','image/png',86400],
  '/icon-maskable-512.png':['public/icon-maskable-512.png','image/png',86400],
  '/site.webmanifest':     ['public/site.webmanifest','application/manifest+json',86400],
  '/brand/story-bg.webp':  ['brand/story-bg.webp','image/webp',3600],
  '/brand/story-bg.jpg':   ['brand/story-bg.jpg','image/jpeg',3600],
};
const ICON_TAGS = `<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png" sizes="32x32">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">`;
// The mark, 20px, for page headers (same geometry as public/favicon.svg, no background tile).
const MARK_SVG = `<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" style="vertical-align:-4px"><path fill="#b9aeff" d="M9.4 9.4H1.6L9.4 1.6Z"/><path fill="#9b8cff" d="M10.6 9.4h7.8L10.6 1.6Z"/><path fill="#7c6af5" d="M9.4 10.6H1.6l7.8 7.8Z"/><path fill="#534ab7" d="M10.6 10.6h7.8l-7.8 7.8Z"/></svg>`;
// Privacy: a profile link always previews the invite image, never the owner's signal.
// Anyone can paste the link into a group chat; the preview must not publish the owner's
// result without the owner choosing to. (The only record of a result story is the
// client-sent, unauthenticated story_card_created event, logged at the tap and not at
// posting, so it is not proof that the owner published anything.) The signal PNGs stay
// on disk for a later opt-in.
function ogImageFor(profile){
  if(!profile)return `${BASE_URL}/og/default.png`;
  return `${BASE_URL}/og/invite.png`;
}
function ogMeta(title,desc,profile=null){
  const img=ogImageFor(profile);
  return `<meta property="og:type" content="website">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:image" content="${img}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:type" content="image/png">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(desc)}">
  <meta name="twitter:image" content="${img}">`;
}

// ── SHARE / TEASER PAGE ───────────────────────────────────────────────────────
// SP-03: Mode label NOT shown on public-facing share/OG pages (context exposure risk for dating mode)
function renderSharePage(profile, responseCount, src=null) {
  const n = esc(profile.name);
  // SP-03: no mode label on public page
  const countText = responseCount >= 3
    ? `<div class="count">${responseCount} ${responseCount===1?'person':'people'} already answered</div>`
    : '';
  // Question 1 right on the page: each option opens the questions with the first question already answered.
  // The server still validates the full answer set on submit.
  const srcQ = src ? `&src=${src}` : '';
  const q0 = getQuestionsForMode(normalizeMode(profile.mode))[0];
  const q0Text = q0.text.replace(/this person/i, () => profile.name); // function: no $-patterns from the name
  const answerBase = `${BASE_URL}/r/${profile.slug}?go=1`;
  // Shuffled per page view (board 4: no option wins by being first; the app shuffles too).
  const opts0 = q0.options.slice();
  for (let i = opts0.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [opts0[i], opts0[j]] = [opts0[j], opts0[i]]; }
  const options = opts0.map(o => `<a class="opt" href="${esc(answerBase + '&a1=' + o.id + srcQ)}">${esc(o.text)}</a>`).join('\n  ');
  return `<!DOCTYPE html>
<html lang="${esc(profile.language||'en')}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
${ogMeta(`${profile.name} wants to know how you really see them`,`Answer anonymously. Your name is never revealed. Takes 90 seconds.`,profile)}
<title>${n} — TellMeMore</title>
${ICON_TAGS}
<style>
*{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#0f0f13;--s1:#16151e;--border:#2a2840;--accent:#7c6af5;--text:#e8e6f0;--muted:#7a78a0;--green:#4ade80}
body{background:var(--bg);color:var(--text);font-family:ui-monospace,'SF Mono',Menlo,Consolas,monospace;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1.5rem}
.card{background:var(--s1);border:1px solid var(--border);border-radius:16px;padding:2.5rem 2rem;max-width:420px;width:100%;text-align:center}
.av{width:72px;height:72px;border-radius:50%;background:var(--accent);display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:500;color:#fff;margin:0 auto 1.5rem}
h1{font-size:1.2rem;font-weight:500;line-height:1.4;margin-bottom:.75rem}
.sub{font-size:.85rem;color:var(--muted);margin-bottom:.5rem;line-height:1.6}
.count{font-size:.75rem;color:var(--muted);margin:.5rem 0}
.anon{font-size:.75rem;color:var(--green);border:1px solid #4ade8030;border-radius:6px;padding:.35rem .75rem;display:inline-block;margin:1rem 0 1.5rem;line-height:1.5}
.btn-p{display:block;width:100%;padding:1rem;background:#6a57e0;color:#fff;border:none;border-radius:10px;font-family:inherit;font-size:.95rem;font-weight:500;cursor:pointer;text-decoration:none;margin-bottom:.75rem}
.btn-s{display:block;width:100%;padding:.85rem;background:transparent;color:var(--muted);border:1px solid var(--border);border-radius:10px;font-family:inherit;font-size:.85rem;cursor:pointer;text-decoration:none}
.btn-p:hover{opacity:.9}.btn-s:hover{border-color:var(--accent);color:var(--text)}
.age{font-size:.75rem;color:var(--text);margin:.25rem 0 .75rem;line-height:1.5}
.q{font-size:.95rem;font-weight:500;line-height:1.5;margin-bottom:.75rem;text-align:left}
.opt{display:block;width:100%;padding:.9rem 1rem;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:10px;font-size:.85rem;line-height:1.5;text-align:left;text-decoration:none;margin-bottom:.5rem}
.opt:hover{border-color:var(--accent)}
.plain{display:block;font-size:.8rem;color:var(--muted);margin:.75rem 0 .5rem}
footer{font-size:.7rem;color:var(--muted);margin-top:1.25rem}footer a{color:var(--muted)}
.brand{display:flex;align-items:center;justify-content:center;gap:8px;font-size:.95rem;font-weight:500;color:#9b8cff;letter-spacing:-.02em;margin-bottom:1.25rem}
</style>
</head>
<body>
<div class="card">
  <div class="brand">${MARK_SVG}<span>TellMeMore</span></div>
  <div class="av">${esc(profile.name.charAt(0).toUpperCase())}</div>
  <h1>${n} wants to know<br>how you really see them</h1>
  <p class="sub">A few short questions. Takes about 90 seconds.</p>
  ${countText}
  <div class="anon">&#x2714;&nbsp; Your answers are shown without your name.<br>We do not reveal who submitted them.</div>
  <p class="age">18+ only. Tapping an answer confirms you are 18 or older. Anonymous.</p>
  <p class="q">${esc(q0Text)}</p>
  ${options}
  <a class="plain" href="${esc(answerBase + srcQ)}">I'm 18+ &#x2014; answer for ${n}</a>
  <a class="btn-s" href="${esc(BASE_URL)}/?from=share">Create your own &#x2192;</a>
  <footer>For people aged 18 and over &middot; <a href="/privacy">Privacy</a> &middot; <a href="/terms">Terms</a></footer>
</div>
</body></html>`;
}

// ── PRIVACY PAGE ──────────────────────────────────────────────────────────────
function renderPrivacyPage(){
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Privacy — TellMeMore</title>
${ICON_TAGS}
<style>body{background:#0f0f13;color:#e8e6f0;font-family:ui-monospace,monospace;max-width:680px;margin:0 auto;padding:3rem 1.5rem;line-height:1.8}h1{font-size:1.3rem;margin-bottom:.5rem}h2{font-size:.95rem;margin:2rem 0 .5rem;color:#7c6af5}p,li{font-size:.875rem;color:#b8b6d0}a{color:#7c6af5}.back{display:inline-block;margin-bottom:2rem;color:#7a78a0;font-size:.8rem;text-decoration:none}</style>
</head><body>
<a class="back" href="/">&larr; Back</a>
<h1>Privacy Policy</h1>
<p>Last updated: ${new Date().toLocaleDateString('en-GB',{year:'numeric',month:'long',day:'numeric'})}</p>
<h2>Who is responsible</h2>
<p>TellMeMore is an early test run by its founder. Contact for any privacy request: <a href="mailto:${PRIVACY_EMAIL}">${PRIVACY_EMAIL}</a>. We answer within 30 days.</p>
<h2>What we collect</h2>
<ul>
<li>Profile owner: email (to send your login link), first name, chosen mode (social / dating), birth year (only to confirm you are 18 or over)</li>
<li>Responders: your multiple-choice answers. No name, no email, no free text.</li>
<li>Technical data: a random session ID, a salted hash of your IP address (for rate limiting and abuse prevention), browser user-agent, and usage events linked to the profile and session IDs</li>
</ul>
<h2>Emails</h2>
<p>We email owners: a welcome email with their share link and a login link when they create a profile; a login link when asked; a short note when 3, 4, 5, 10, 25 or 50 people have answered; one reminder about a day after creating a profile if fewer than 3 people have answered; and one note when a new round can start. Every email after you sign up has a link to stop them. No marketing email.</p>
<h2>Legal basis</h2>
<p>Owners: to provide the service you asked for. Responders and technical data: our legitimate interest in running the service safely and preventing abuse.</p>
<h2>Anonymity</h2>
<p>Owners see only patterns combined from at least 3 responses in the same round, never an individual answer or who gave it. When an owner starts a new round, the old round keeps only its top signal and its number of answers; rounds are never combined. The hashed IP and session ID are stored and could be disclosed if the law requires it. A hash is not a guarantee of anonymity.</p>
<h2>Who processes data</h2>
<p>Hosting: Railway. Email delivery: Resend (United States). Data may be stored or processed outside Turkey and the EU. We do not use advertising networks, external fonts or trackers, and we never sell data.</p>
<h2>Retention</h2>
<p>Test-phase data is deleted at the latest 90 days after the test ends. Login links work once and expire after 24 hours (when requested) or 72 hours (in our emails); sessions after 30 days.</p>
<h2>Age requirement</h2>
<p>TellMeMore is for people aged 18 and over, both owners and responders.</p>
<h2>Your rights</h2>
<p>Owners can delete their profile and every response to it at any time from the results screen; this is permanent. Anyone, including a person a profile is about, can ask for access, correction or deletion at <a href="mailto:${PRIVACY_EMAIL}">${PRIVACY_EMAIL}</a>.</p>
</body></html>`;
}

// ── TERMS PAGE ────────────────────────────────────────────────────────────────
function renderTermsPage(){
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Terms — TellMeMore</title>
${ICON_TAGS}
<style>body{background:#0f0f13;color:#e8e6f0;font-family:ui-monospace,monospace;max-width:680px;margin:0 auto;padding:3rem 1.5rem;line-height:1.8}h1{font-size:1.3rem;margin-bottom:.5rem}h2{font-size:.95rem;margin:2rem 0 .5rem;color:#7c6af5}p,li{font-size:.875rem;color:#b8b6d0}a{color:#7c6af5}.back{display:inline-block;margin-bottom:2rem;color:#7a78a0;font-size:.8rem;text-decoration:none}</style>
</head><body>
<a class="back" href="/">&larr; Back</a>
<h1>Terms of Use</h1>
<h2>Eligibility</h2><p>You must be at least 18 years old to create a profile or answer questions.</p>
<h2>Your own profile only</h2><p>Create a profile only about yourself. Profiles about another person will be removed. To report one, email ${PRIVACY_EMAIL} with the link.</p>
<h2>Acceptable use</h2><p>Do not use TellMeMore to harass, target, or harm others. Profiles created to gather coordinated negative responses about a specific person violate these terms and will be removed.</p>
<h2>Anonymity and responses</h2><p>Responses are submitted without identity. Profile owners see aggregated signals from at least 3 responses in the same round, never individual answers. Owners can hide any response from their result.</p>
<h2>No guaranteed accuracy</h2><p>Results represent the aggregated perception of respondents, not objective fact or psychological assessment. TellMeMore is not a clinical tool.</p>
<h2>Data</h2><p>See our <a href="/privacy">Privacy Policy</a>.</p>
</body></html>`;
}

// ── K GAUGE (weekly cohorts) ──────────────────────────────────────────────────
// Cohort = profiles created in the same UTC week (Monday start). Aggregates only:
// no names, emails, slugs or answers. Metrics per cohort:
//   shared%   owners with ≥1 share event (share link, story card, link copy)
//   3in48%    owners with ≥3 visible answers within 48h of creating the profile
//   complete% responder completion: response_submitted ÷ responder_started (to cohort profiles)
//   avgR      visible answers per profile
//   c         profiles created by responders of cohort profiles ÷ answers to cohort profiles
//   K         avgR × c  (= new owners per owner)
//   D7%       owners (profiles ≥7 days old) with a result view on day 7 or later
const SHARE_EVENTS=['share_clicked','share_after_result','story_card_created','story_shared','story_card_shared','link_copied'];
function weekStart(ts){
  const d=new Date(ts); const day=(d.getUTCDay()+6)%7; // Monday=0
  return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-day);
}
// Rounds: cohort maths counts answers from all rounds. c = conversions ÷ answers, and
// conversions (referrals) are not tied to a round, so answers must not be either;
// K = avgR × c = conversions per owner is the same either way. "3 in 48h" is round 1 by
// construction (a round 2 opens after 7 days). Admin only, aggregates only.
function computeCohorts(weeks=12, now=Date.now()){
  const day=864e5;
  const since=weekStart(now)-(weeks-1)*7*day;
  const profiles=db.prepare('SELECT id,created_at FROM profiles WHERE created_at>=? ORDER BY created_at').all(since);
  if(!profiles.length)return [];
  const ids=new Set(profiles.map(p=>p.id));
  const byId=new Map(profiles.map(p=>[p.id,p]));
  const per=new Map(profiles.map(p=>[p.id,{shared:false,resp:0,in48:0,started:0,submitted:0,conv:0,d7:false}]));
  for(const r of db.prepare('SELECT profile_id,created_at FROM responses WHERE hidden=0 AND created_at>=?').all(since)){
    if(!ids.has(r.profile_id))continue;
    const m=per.get(r.profile_id); m.resp++;
    if(r.created_at<=byId.get(r.profile_id).created_at+2*day)m.in48++;
  }
  const ph=SHARE_EVENTS.map(()=>'?').join(',');
  for(const e of db.prepare(`SELECT DISTINCT profile_id FROM analytics WHERE created_at>=? AND event IN (${ph})`).all(since,...SHARE_EVENTS)){
    if(ids.has(e.profile_id))per.get(e.profile_id).shared=true;
  }
  for(const e of db.prepare("SELECT event,profile_id,COUNT(*) n FROM analytics WHERE created_at>=? AND event IN ('responder_started','response_submitted') GROUP BY event,profile_id").all(since)){
    if(!ids.has(e.profile_id))continue;
    const m=per.get(e.profile_id);
    if(e.event==='responder_started')m.started+=e.n; else m.submitted+=e.n;
  }
  for(const r of db.prepare("SELECT referrer_profile_id,COUNT(*) n FROM referrals WHERE converted=1 AND src='responder' GROUP BY referrer_profile_id").all()){
    if(ids.has(r.referrer_profile_id))per.get(r.referrer_profile_id).conv+=r.n;
  }
  for(const e of db.prepare("SELECT profile_id,MAX(created_at) last FROM analytics WHERE event='result_viewed' AND created_at>=? GROUP BY profile_id").all(since)){
    if(!ids.has(e.profile_id))continue;
    if(e.last>=byId.get(e.profile_id).created_at+7*day)per.get(e.profile_id).d7=true;
  }
  const cohorts=new Map();
  for(const p of profiles){
    const w=weekStart(p.created_at);
    if(!cohorts.has(w))cohorts.set(w,{week:w,profiles:0,shared:0,in48:0,in48Eligible:0,started:0,submitted:0,resp:0,conv:0,d7:0,d7Eligible:0});
    const c=cohorts.get(w), m=per.get(p.id);
    c.profiles++; if(m.shared)c.shared++;
    if(now-p.created_at>=2*day){c.in48Eligible++; if(m.in48>=3)c.in48++;}
    c.started+=m.started; c.submitted+=m.submitted; c.resp+=m.resp; c.conv+=m.conv;
    if(now-p.created_at>=7*day){c.d7Eligible++; if(m.d7)c.d7++;}
  }
  return [...cohorts.values()].sort((a,b)=>b.week-a.week).map(c=>{
    const avgR=c.profiles?c.resp/c.profiles:0;
    const cc=c.resp?c.conv/c.resp:null;
    return {...c,
      sharedPct:c.profiles?c.shared/c.profiles:null,
      in48Pct:c.in48Eligible?c.in48/c.in48Eligible:null,
      completePct:c.started?Math.min(1,c.submitted/c.started):null,
      avgR, c:cc, K:cc===null?0:avgR*cc,
      d7Pct:c.d7Eligible?c.d7/c.d7Eligible:null};
  });
}
function renderKGauge(){
  const rows=computeCohorts();
  const pct=v=>v===null||v===undefined?'&#x2014;':Math.round(v*100)+'%';
  const num=(v,d=2)=>v===null||v===undefined?'&#x2014;':Number(v).toFixed(d);
  const tone=(v,kill,ok)=>v===null||v===undefined?'':v<kill?' class="bad"':v>=ok?' class="good"':'';
  const lbl=w=>new Date(w).toISOString().slice(5,10);
  // Headline: newest cohort that is at least 7 days old (complete-ish), else the newest.
  const head=rows.find(r=>Date.now()-r.week>=7*864e5)||rows[0];
  const headline=head?`<div class="kh"><div><div class="kn${head.K<0.3?' bad':head.K>=1?' good':''}">${num(head.K)}</div><div class="ml">K &#xB7; week of ${lbl(head.week)}</div></div>
<div><div class="kn">${pct(head.c)}</div><div class="ml">c (owners per answer)</div></div>
<div><div class="kn">${num(head.avgR,1)}</div><div class="ml">answers / profile</div></div></div>`:'<p class="ml">No profiles in the last 12 weeks.</p>';
  return `<h2>K gauge &#x2014; weekly cohorts (by profile created week, UTC)</h2>
${headline}
<div class="scroll"><table class="kt"><thead><tr><th>Week</th><th>New</th><th>Shared</th><th>3 in 48h</th><th>Resp. done</th><th>Ans/prof</th><th>c</th><th>K</th><th>D7</th></tr></thead><tbody>
${rows.map(r=>`<tr><td>${lbl(r.week)}</td><td>${r.profiles}</td><td${tone(r.sharedPct,.4,.75)}>${pct(r.sharedPct)}</td><td${tone(r.in48Pct,.2,.6)}>${pct(r.in48Pct)}</td><td${tone(r.completePct,.6,.85)}>${pct(r.completePct)}</td><td>${num(r.avgR,1)}</td><td>${pct(r.c)}</td><td${tone(r.K,.3,1)}><b>${num(r.K)}</b></td><td${tone(r.d7Pct,.1,.4)}>${pct(r.d7Pct)}</td></tr>`).join('')}
</tbody></table></div>
<p class="ml">K = answers per profile &#xD7; c. c = profiles made by people who answered this cohort &#xF7; answers. 3 in 48h and D7 count only profiles old enough. Kill / viral lines: K &lt;0.3 / &#x2265;1, shared &lt;40% / &#x2265;75%, 3 in 48h &lt;20% / &#x2265;60%, completion &lt;60% / &#x2265;85%, D7 &lt;10% / &#x2265;40%.</p>`;
}

// ── ADMIN DASHBOARD ───────────────────────────────────────────────────────────
function renderAdminPage(){
  const now=Date.now(); const day=864e5; const week=7*day;
  const p  =db.prepare('SELECT COUNT(*) AS n FROM profiles').get().n;
  const r  =db.prepare('SELECT COUNT(*) AS n FROM responses WHERE hidden=0').get().n;
  const rh =db.prepare('SELECT COUNT(*) AS n FROM responses WHERE hidden=1').get().n;
  const rpts=db.prepare('SELECT COUNT(*) AS n FROM reports WHERE resolved=0').get().n;
  const u  =db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const pt =db.prepare('SELECT COUNT(*) AS n FROM profiles WHERE created_at>?').get(now-day).n;
  const rt =db.prepare('SELECT COUNT(*) AS n FROM responses WHERE created_at>?').get(now-day).n;
  const avg=db.prepare('SELECT ROUND(AVG(cnt),1) AS a FROM (SELECT COUNT(*) cnt FROM responses WHERE hidden=0 GROUP BY profile_id)').get().a||0;
  const sh =db.prepare("SELECT COUNT(*) AS n FROM analytics WHERE event='share_clicked'").get().n;
  const shAR=db.prepare("SELECT COUNT(*) AS n FROM analytics WHERE event='share_after_result'").get().n;
  const rv =db.prepare("SELECT COUNT(*) AS n FROM analytics WHERE event='result_viewed'").get().n;
  const conv=db.prepare('SELECT COUNT(*) AS n FROM referrals WHERE converted=1').get().n;
  const refT=db.prepare('SELECT COUNT(*) AS n FROM referrals').get().n;
  const story=db.prepare("SELECT COUNT(*) AS n FROM analytics WHERE event IN ('story_card_created')").get().n;
  const selfG=db.prepare("SELECT COUNT(*) AS n FROM profiles WHERE self_answers IS NOT NULL").get().n;
  const rounds2=db.prepare("SELECT COUNT(*) AS n FROM profiles WHERE COALESCE(round,1)>1").get().n;

  // LD-05: profile distribution by tier (locked/first_signals/emerging/unlocked)
  const profilesAt0  =db.prepare('SELECT COUNT(*) AS n FROM (SELECT p.id FROM profiles p LEFT JOIN responses r ON r.profile_id=p.id AND r.hidden=0 AND r.round=COALESCE(p.round,1) GROUP BY p.id HAVING COUNT(r.id)=0)').get().n;
  const profilesAt1  =db.prepare('SELECT COUNT(*) AS n FROM (SELECT p.id FROM profiles p JOIN responses r ON r.profile_id=p.id AND r.hidden=0 AND r.round=COALESCE(p.round,1) GROUP BY p.id HAVING COUNT(r.id) BETWEEN 1 AND 2)').get().n;
  const profilesAt3  =db.prepare('SELECT COUNT(*) AS n FROM (SELECT p.id FROM profiles p JOIN responses r ON r.profile_id=p.id AND r.hidden=0 AND r.round=COALESCE(p.round,1) GROUP BY p.id HAVING COUNT(r.id) BETWEEN 3 AND 4)').get().n;
  const profilesAt5  =db.prepare('SELECT COUNT(*) AS n FROM (SELECT p.id FROM profiles p JOIN responses r ON r.profile_id=p.id AND r.hidden=0 AND r.round=COALESCE(p.round,1) GROUP BY p.id HAVING COUNT(r.id) >= 5)').get().n;

  const top=db.prepare('SELECT p.share_id,COUNT(r.id) cnt FROM profiles p LEFT JOIN responses r ON r.profile_id=p.id AND r.hidden=0 GROUP BY p.id ORDER BY cnt DESC LIMIT 10').all();
  const events=db.prepare('SELECT event,COUNT(*) n FROM analytics WHERE created_at>? GROUP BY event ORDER BY n DESC').all(now-week);
  // v4.2 P1: mode split with normalizeMode — romance and dating merged into dating
  const modeSplit=db.prepare("SELECT CASE WHEN mode IN ('dating','romance') THEN 'dating' ELSE 'friends' END AS nm, COUNT(*) AS n FROM profiles GROUP BY nm").all();

  const m=(l,v,warn=false)=>`<tr><td>${l}</td><td style="font-weight:500;color:${warn?'#f87171':'#7c6af5'}">${v}</td></tr>`;
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Admin — TellMeMore</title>
<style>body{background:#0f0f13;color:#e8e6f0;font-family:ui-monospace,monospace;padding:1rem;max-width:960px;margin:0 auto}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}
.kt{font-size:.75rem;white-space:nowrap}.kt th,.kt td{padding:.4rem .45rem}
.kh{display:flex;gap:1.5rem;flex-wrap:wrap;margin-bottom:1rem}.kn{font-size:2rem;font-weight:500;color:#7c6af5}
.bad{color:#f87171!important}.good{color:#4ade80!important}
h1{font-size:1.1rem;color:#7c6af5;margin-bottom:2rem}h2{font-size:.8rem;color:#7a78a0;text-transform:uppercase;letter-spacing:.08em;margin:2rem 0 .75rem}
table{width:100%;border-collapse:collapse;font-size:.85rem;margin-bottom:1rem}
th,td{padding:.5rem .75rem;text-align:left;border-bottom:1px solid #2a2840}th{color:#7a78a0;font-weight:400}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:1rem;margin-bottom:2rem}
.mc{background:#16151e;border:1px solid #2a2840;border-radius:10px;padding:1rem}
.mn{font-size:1.6rem;font-weight:500;color:#7c6af5}.ml{font-size:.75rem;color:#7a78a0;margin-top:.25rem}
.warn{color:#f87171!important}
</style></head><body>
<h1>TellMeMore — Admin Dashboard (v4)</h1>
${renderKGauge()}
<div class="grid">
<div class="mc"><div class="mn">${p}</div><div class="ml">Total profiles</div></div>
<div class="mc"><div class="mn">${r}</div><div class="ml">Total responses</div></div>
<div class="mc"><div class="mn">${u}</div><div class="ml">Users (owners)</div></div>
<div class="mc"><div class="mn">${avg}</div><div class="ml">Avg responses/profile</div></div>
<div class="mc"><div class="mn">${pt}</div><div class="ml">Profiles today</div></div>
<div class="mc"><div class="mn">${rt}</div><div class="ml">Responses today</div></div>
<div class="mc"><div class="mn ${rpts>0?'warn':''}">${rpts}</div><div class="ml">Open reports</div></div>
<div class="mc"><div class="mn">${rh}</div><div class="ml">Hidden responses</div></div>
</div>

<h2>Mode split (v4.2: romance normalised → dating)</h2>
<table><tbody>
${modeSplit.map(r=>m(r.nm+' profiles',r.n)).join('')}
</tbody></table>

<h2>Unlock funnel, current round (LD-05: locked / first_signals / emerging / unlocked)</h2>
<table><tbody>
${m('0 responses (locked)',profilesAt0)}
${m('1-2 responses (first signals)',profilesAt1)}
${m('3-4 responses (emerging)',profilesAt3)}
${m('5+ responses (unlocked)',profilesAt5)}
</tbody></table>

<h2>K-factor indicators</h2>
<table><tbody>
${m('Share clicks',sh)}
${m('Result views',rv)}
${m('Re-shares after result',shAR)}
${m('Story cards made',story)}
${m('Owners who guessed themselves',selfG)}
${m('Profiles in round 2 or later',rounds2)}
${m('Total referrals tracked',refT)}
${m('Referral → new profile conversions',conv)}
</tbody></table>

<h2>Top profiles by response count</h2>
<table><thead><tr><th>Profile (share id)</th><th>Responses</th></tr></thead><tbody>
${top.map(t=>`<tr><td>${esc(t.share_id)}</td><td>${t.cnt}</td></tr>`).join('')}
</tbody></table>

<h2>Analytics events (last 7 days)</h2>
<table><thead><tr><th>Event</th><th>Count</th></tr></thead><tbody>
${events.map(e=>`<tr><td>${esc(e.event)}</td><td>${e.n}</td></tr>`).join('')}
</tbody></table>

<h2>Question bank / credibility</h2>
<table><tbody>
${(()=>{const cv=coverageReport();return [
  m('Question bank version',cv.version),
  m('Total questions (LD-06: should be 7)',cv.total,cv.total!==7),
  m('Mapped questions',cv.mapped),
  m('Mapping coverage',cv.coverage,cv.coverage!=='100%'),
  m('Signal count',cv.signalCount),
  m('Unmapped questions',cv.unmapped.length?cv.unmapped.join(','):'None',cv.unmapped.length>0),
].join('');})()}
</tbody></table>

<p style="font-size:.75rem;color:#7a78a0;margin-top:2rem">Refreshed: ${new Date().toISOString()} &nbsp;|&nbsp; <a href="/admin/credibility" style="color:#7c6af5">Run credibility test</a></p>
</body></html>`;
}

// ── HTTP HELPERS ──────────────────────────────────────────────────────────────
function json(res,data,status=200){const b=JSON.stringify(data);res.writeHead(status,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(b)});res.end(b);}
function err(res,msg,status=400){json(res,{error:msg},status);}
function html(res,body,status=200){res.writeHead(status,{'Content-Type':'text/html; charset=utf-8'});res.end(body);}
function redirect(res,loc){res.writeHead(302,{Location:loc});res.end();}
async function readBody(req,max=65536){return new Promise((ok,fail)=>{const c=[];let s=0;req.on('data',d=>{s+=d.length;if(s>max)fail(new Error('too large'));else c.push(d);});req.on('end',()=>ok(Buffer.concat(c).toString('utf8')));req.on('error',fail);});}
async function parseBody(req){return readBody(req).then(b=>{try{return JSON.parse(b);}catch{return{};}});}
// SECURITY: the left-most X-Forwarded-For entry is set by the client and can be forged
// to bypass rate limits. Use the entry added by our own proxy (right-most, after
// TRUST_PROXY_HOPS-1 trusted hops). Default 1 hop = Railway edge.
// X-Forwarded-For is trusted only behind a known proxy: TRUST_PROXY_HOPS set, or on Railway.
// Anywhere else the header is ignored, so a client cannot forge its own IP.
const TRUST_PROXY_HOPS = parseInt(process.env.TRUST_PROXY_HOPS || (process.env.RAILWAY_ENVIRONMENT_NAME ? '1' : '0'), 10) || 0;
function clientIp(req){
  if(TRUST_PROXY_HOPS>0){
    const xff=(req.headers['x-forwarded-for']||'').split(',').map(x=>x.trim()).filter(Boolean);
    if(xff.length) return xff[Math.max(0, xff.length-TRUST_PROXY_HOPS)];
  }
  return req.socket.remoteAddress||'';
}
function basicAuth(req){const h=req.headers.authorization||'';const d=Buffer.from(h.replace('Basic ',''),'base64').toString();const[,p]=d.split(':');return p;}

// ── SERVER ────────────────────────────────────────────────────────────────────
const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('X-XSS-Protection','1; mode=block');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  if(SECURE_COOKIE) res.setHeader('Strict-Transport-Security','max-age=31536000');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'");

  const parsed  =new url.URL(req.url,'http://localhost');
  const pathname=parsed.pathname;
  const method  =req.method;
  const ip      =clientIp(req);

  try {

    // ── STATIC ───────────────────────────────────────────────────────────────
    if(method==='GET'&&(pathname==='/'||pathname.startsWith('/r/'))){
      const c=fs.readFileSync(APP_HTML,'utf8');
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Length':Buffer.byteLength(c)});
      return res.end(c);
    }

    // ── PUBLIC SHARE TEASER ───────────────────────────────────────────────────
    if(method==='GET'&&pathname.startsWith('/s/')){
      const sid=sanitize(pathname.slice(3),20);
      const profile=db.prepare('SELECT * FROM profiles WHERE share_id=?').get(sid);
      if(!profile)return html(res,'<body style="background:#0f0f13;color:#e8e6f0;font-family:monospace;padding:2rem">Profile not found.</body>',404);
      const rCount=roundCount(profile.id,curRound(profile));
      const qsrc=parsed.searchParams.get('src'); const src=(qsrc==='story'||qsrc==='link'||qsrc==='wa')?qsrc:null; // whitelist
      track('teaser_viewed',{profileId:profile.id,platform:sanitize(req.headers['user-agent']||'',100),metadata:src?{src}:null});
      return html(res,renderSharePage(profile,rCount,src));
    }

    if(method==='GET'&&pathname==='/privacy')return html(res,renderPrivacyPage());
    if(method==='GET'&&pathname==='/terms')  return html(res,renderTermsPage());

    // ── HEALTH CHECK ──────────────────────────────────────────────────────────
    if(method==='GET'&&pathname==='/health'){
      if(!db) return json(res,{status:'error',message:'database not initialized'},503);
      return json(res,{status:'ok',version:'v4',questions:coverageReport().total});
    }

    // ── ADMIN ─────────────────────────────────────────────────────────────────
    if(method==='GET'&&pathname==='/admin'){
      if(!ADMIN_PASS||basicAuth(req)!==ADMIN_PASS){res.writeHead(401,{'WWW-Authenticate':'Basic realm="TellMeMore Admin"'});return res.end('Unauthorized');}
      return html(res,renderAdminPage());
    }
    if(method==='GET'&&pathname==='/admin/credibility'){
      if(!ADMIN_PASS||basicAuth(req)!==ADMIN_PASS){res.writeHead(401,{'WWW-Authenticate':'Basic realm="TellMeMore Admin"'});return res.end('Unauthorized');}
      const r=credibilityTest();
      const cv=coverageReport();
      return json(res,{coverageReport:cv,credibilityTest:r});
    }

    // ── API: CREATE PROFILE ───────────────────────────────────────────────────
    // LD-04: valid modes are 'friends' and 'dating' only
    if(method==='POST'&&pathname==='/api/profile'){
      if(!rateLimit(`prof:${hashIp(ip)}`,30,3600000))return err(res,'Too many profiles. Try again later.',429);
      const body=await parseBody(req);
      const name =sanitize(body.name||'',60);
      // LD-04: reject any mode not in ['friends','dating']
      const mode =['friends','dating'].includes(body.mode)?body.mode:'friends';
      const lang =sanitize(body.language||'en',10);
      const email=sanitize(body.email||'',200).toLowerCase();
      const birthYear=parseInt(body.birthYear,10);
      const thisYear=new Date().getUTCFullYear();
      if(!name||name.length<2)return err(res,'Name is required (min 2 chars).');
      if(!email||!email.includes('@'))return err(res,'Valid email is required to recover your results.');
      if(!birthYear||birthYear<1900||birthYear>thisYear)return err(res,'Please enter your birth year.');
      if(thisYear-birthYear<18)return err(res,'TellMeMore is for people aged 18 and over.',403);
      // Optional "guess yourself first" answers. Invalid or partial sets are ignored, not an error.
      let selfJson=null;
      if(body.selfAnswers){ const va=validateAnyBank(getQuestionsForMode(mode),body.selfAnswers); if(!va.error)selfJson=JSON.stringify(va.safe); }
      // SECURITY: an email that already exists is never attached to a new profile without proof
      // of ownership (that let anyone hijack someone's account by typing their email).
      // Instead the owner gets a login link, same reply as a new account would not leak existence.
      const existing=db.prepare('SELECT id FROM users WHERE email=?').get(email);
      if(existing){
        const last=db.prepare('SELECT id FROM profiles WHERE user_id=? ORDER BY created_at DESC LIMIT 1').get(existing.id);
        const t=tok();
        db.prepare('UPDATE magic_tokens SET used=1 WHERE user_id=?').run(existing.id);
        db.prepare('INSERT INTO magic_tokens(token,user_id,profile_id,expires_at,used)VALUES(?,?,?,?,0)').run(t,existing.id,last?.id||null,Date.now()+24*3600000);
        sendMagicEmail(email,`${BASE_URL}/api/auth/verify?token=${t}`).catch(()=>{});
        return json(res,{exists:true,error:'This email already has a profile. We sent you a login link.'},409);
      }
      const user={id:uid()};
      db.prepare('INSERT INTO users(id,email,birth_year,created_at)VALUES(?,?,?,?)').run(user.id,email,birthYear,Date.now());
      const profileId=uid(); const slug=slugify(name); const sId=shareId(); const sessionTok=tok();
      db.prepare('INSERT INTO profiles(id,user_id,slug,share_id,name,mode,language,question_version,self_answers,created_at)VALUES(?,?,?,?,?,?,?,?,?,?)').run(profileId,user.id,slug,sId,name,mode,lang,QUESTION_BANK_VERSION,selfJson,Date.now());
      db.prepare('INSERT INTO owner_sessions(token,user_id,profile_id,expires_at)VALUES(?,?,?,?)').run(sessionTok,user.id,profileId,Date.now()+30*864e5);
      setSessionCookie(res,sessionTok);
      sendWelcome(user,email,profileId,`${BASE_URL}/s/${sId}`); // not awaited
      track('profile_created',{profileId,userId:user.id,language:lang});
      if(selfJson)track('self_guess_saved',{profileId,userId:user.id});
      // Referral attribution: if this browser tab answered someone else's profile, credit it.
      const respSession=sanitize(body.sessionId||'',40);
      if(respSession){
        const answered=db.prepare('SELECT profile_id FROM responses WHERE session_id=? ORDER BY created_at DESC LIMIT 1').get(respSession);
        if(answered&&answered.profile_id!==profileId){
          const ref=db.prepare('SELECT share_id FROM profiles WHERE id=?').get(answered.profile_id);
          db.prepare('INSERT INTO referrals(id,share_id,referrer_profile_id,responder_session,invited_profile_id,src,converted,created_at)VALUES(?,?,?,?,?,?,1,?)').run(uid(),ref?ref.share_id:'',answered.profile_id,respSession,profileId,'responder',Date.now());
          track('own_profile_created_after_response',{profileId,sessionId:respSession});
        }
      }
      return json(res,{profileId,slug,shareId:sId,shareUrl:`${BASE_URL}/s/${sId}`,respondUrl:`${BASE_URL}/r/${slug}`,name,mode},201);
    }

    // ── API: ME ───────────────────────────────────────────────────────────────
    if(method==='GET'&&pathname==='/api/me'){
      const sess=validateSession(getSession(req));
      if(!sess)return err(res,'Not authenticated.',401);
      const profile=db.prepare('SELECT id,slug,share_id,name,mode,language FROM profiles WHERE id=?').get(sess.profileId);
      // v4.2 P1: normalizeMode on all profile reads from DB
      if(profile) profile.mode = normalizeMode(profile.mode);
      return json(res,{userId:sess.userId,profileId:sess.profileId,profile});
    }

    // ── API: PROFILE (public) ─────────────────────────────────────────────────
    if(method==='GET'&&pathname.startsWith('/api/profile/')){
      const slug=sanitize(pathname.slice(13),60);
      const profile=db.prepare('SELECT id,slug,share_id,name,mode,language FROM profiles WHERE slug=?').get(slug);
      if(!profile)return err(res,'Profile not found.',404);
      // v4.2 P1: normalizeMode — old 'romance' profiles return as 'dating'
      profile.mode = normalizeMode(profile.mode);
      // Wording only: the signal weights stay on the server, so nobody can read off which
      // answer pushes which label and steer a friend's result (board 5, trust & safety).
      const questions=getQuestionsForMode(profile.mode).map(q=>({id:q.id,text:q.text,options:q.options.map(o=>({id:o.id,text:o.text}))}));
      return json(res,{profile,questions});
    }

    // ── API: AUTH/EMAIL (magic link request) ──────────────────────────────────
    if(method==='POST'&&pathname==='/api/auth/email'){
      if(!rateLimit(`auth:${hashIp(ip)}`,5,3600000))return err(res,'Too many requests. Try again later.',429);
      const body=await parseBody(req);
      const email=sanitize(body.email||'',200).toLowerCase();
      if(!email||!email.includes('@'))return err(res,'Valid email required.');
      if(!rateLimit(`auth-email:${email}`,3,3600000))return err(res,'Too many requests. Try again later.',429);
      // SECURITY: the magic link is NEVER returned in the HTTP response (that let anyone
      // who knew an owner's email open their results). It goes by email only; without
      // RESEND_API_KEY it is written to the server log for the operator.
      // The reply is the same whether or not the email exists (no account enumeration).
      const user=db.prepare('SELECT * FROM users WHERE email=?').get(email);
      if(user){
        const profile=db.prepare('SELECT * FROM profiles WHERE user_id=? ORDER BY created_at DESC LIMIT 1').get(user.id);
        db.prepare('UPDATE magic_tokens SET used=1 WHERE user_id=?').run(user.id);
        const t=tok();
        db.prepare('INSERT INTO magic_tokens(token,user_id,profile_id,expires_at,used)VALUES(?,?,?,?,0)').run(t,user.id,profile?.id||null,Date.now()+24*3600000);
        const magicUrl=`${BASE_URL}/api/auth/verify?token=${t}`;
        sendMagicEmail(email,magicUrl).catch(()=>{}); // not awaited: equal response time either way
        track('return_requested',{userId:user.id});
      }
      return json(res,{sent:true});
    }

    // ── API: AUTH/VERIFY ──────────────────────────────────────────────────────
    if(method==='GET'&&pathname==='/api/auth/verify'){
      const t=sanitize(parsed.searchParams.get('token')||'',70);
      const row=db.prepare('SELECT * FROM magic_tokens WHERE token=? AND used=0 AND expires_at>?').get(t,Date.now());
      if(!row)return redirect(res,'/?auth=expired');
      db.prepare('UPDATE magic_tokens SET used=1 WHERE token=?').run(t);
      if(!row.profile_id)return redirect(res,'/?auth=noprofile');
      const sessionTok=tok();
      db.prepare('INSERT INTO owner_sessions(token,user_id,profile_id,expires_at)VALUES(?,?,?,?)').run(sessionTok,row.user_id,row.profile_id,Date.now()+30*864e5);
      setSessionCookie(res,sessionTok);
      return redirect(res,`/r/results?verified=1`);
    }

    // ── NOTIFICATION OPT-OUT (link in the email) ─────────────────────────────
    if(method==='GET'&&pathname==='/api/notify/off'){
      const u=sanitize(parsed.searchParams.get('u')||'',40), sg=sanitize(parsed.searchParams.get('s')||'',40);
      const ok=u&&sg&&sg.length===24&&crypto.timingSafeEqual(Buffer.from(sg),Buffer.from(notifySig(u)));
      if(ok)db.prepare('UPDATE users SET notify=0 WHERE id=?').run(u);
      return html(res,`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:monospace;background:#0f0f13;color:#e8e6f0;padding:2rem">${ok?'Done. You will not get these emails any more.':'This link is not valid.'}</body>`);
    }

    // ── API: DELETE MY DATA (owner, permanent) ─────────────────────────────────
    if(method==='DELETE'&&pathname==='/api/me'){
      const sess=validateSession(getSession(req));
      if(!sess)return err(res,'Not authenticated.',401);
      const pids=db.prepare('SELECT id FROM profiles WHERE user_id=?').all(sess.userId).map(r=>r.id);
      db.exec('BEGIN');
      try{
        for(const pid of pids){
          db.prepare('DELETE FROM reports WHERE response_id IN (SELECT id FROM responses WHERE profile_id=?)').run(pid);
          db.prepare('DELETE FROM responses WHERE profile_id=?').run(pid);
          db.prepare('DELETE FROM referrals WHERE referrer_profile_id=? OR invited_profile_id=?').run(pid,pid);
          db.prepare('DELETE FROM analytics WHERE profile_id=?').run(pid);
        }
        db.prepare('DELETE FROM analytics WHERE user_id=?').run(sess.userId);
        db.prepare('DELETE FROM owner_sessions WHERE user_id=?').run(sess.userId);
        db.prepare('DELETE FROM magic_tokens WHERE user_id=?').run(sess.userId);
        db.prepare('DELETE FROM profiles WHERE user_id=?').run(sess.userId);
        db.prepare('DELETE FROM users WHERE id=?').run(sess.userId);
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
      clearCookie(res);
      return json(res,{ok:true,deleted:true});
    }

    // ── API: LOGOUT ───────────────────────────────────────────────────────────
    if(method==='DELETE'&&pathname==='/api/auth/logout'){
      const t=getSession(req);if(t)db.prepare('DELETE FROM owner_sessions WHERE token=?').run(t);
      clearCookie(res);return json(res,{ok:true});
    }

    // ── API: SELF GUESS (owner only) ──────────────────────────────────────────
    // The owner answers the same 7 questions about themselves. Stored on the profile row,
    // never in responses: it does not count as an answer and never changes friends' results,
    // counts, notifications or preview images. It can be set or changed only while the
    // results are still locked, so it stays a guess made before seeing what friends said.
    if(method==='POST'&&pathname==='/api/self'){
      const sess=validateSession(getSession(req));
      if(!sess)return err(res,'Not authenticated.',401);
      if(!rateLimit(`self:${sess.profileId}`,20,3600000))return err(res,'Too many requests. Try again later.',429);
      const body=await parseBody(req,4096);
      const profile=db.prepare('SELECT * FROM profiles WHERE id=?').get(sess.profileId);
      if(!profile)return err(res,'Profile not found.',404);
      const n=db.prepare('SELECT COUNT(*) AS n FROM responses WHERE profile_id=? AND round=?').get(profile.id,curRound(profile)).n; // current round; hidden rows count too: hiding must not re-open the guess
      if(n>=UNLOCK_THRESHOLDS.first_signals)return err(res,'Your guess is locked once friends\' answers start to show.',409);
      const va=validateAnyBank(getQuestionsForMode(profile.mode),body.answers||{});
      if(va.error)return err(res,va.error);
      db.prepare('UPDATE profiles SET self_answers=? WHERE id=?').run(JSON.stringify(va.safe),profile.id);
      track('self_guess_saved',{profileId:profile.id,userId:sess.userId});
      return json(res,{ok:true});
    }

    // ── API: START A NEW ROUND (owner only) ─────────────────────────────────
    // Allowed when the current round has ≥5 visible answers and began ≥7 days ago, at most
    // 12 rounds. The closed round keeps only its primary label and count. The count starts
    // again at 0 and the self guess resets (it is never counted either way).
    if(method==='POST'&&pathname==='/api/round'){
      const sess=validateSession(getSession(req));
      if(!sess)return err(res,'Not authenticated.',401);
      if(!rateLimit(`round:${sess.profileId}`,5,3600000))return err(res,'Too many requests. Try again later.',429);
      const profile=db.prepare('SELECT * FROM profiles WHERE id=?').get(sess.profileId);
      if(!profile)return err(res,'Profile not found.',404);
      const r=curRound(profile);
      if(r>=MAX_ROUNDS)return err(res,'This profile has reached the last round.',409);
      const rows=roundRows(profile.id,r);
      if(rows.length<UNLOCK_THRESHOLDS.unlocked)return err(res,`A new round opens once ${UNLOCK_THRESHOLDS.unlocked} people have answered this round.`,409);
      const at=roundEligibleAt(profile), now=Date.now();
      if(now<at)return err(res,`A new round opens on ${new Date(at).toISOString().slice(0,10)}.`,409);
      const prim=computeResult(rows).primary;
      if(!prim)return err(res,'No result to save for this round yet.',409);
      const past=pastRoundsOf(profile);
      past.push({round:r,signal:prim.signal,label:prim.label,n:rows.length,closedAt:now});
      const ch=db.prepare('UPDATE profiles SET round=?,round_started_at=?,self_answers=NULL,past_rounds=? WHERE id=? AND COALESCE(round,1)=?').run(r+1,now,JSON.stringify(past),profile.id,r).changes;
      if(ch!==1)return err(res,'The round already changed. Reload.',409);
      track('round_started',{profileId:profile.id,userId:sess.userId,metadata:{round:r+1}});
      return json(res,{ok:true,round:r+1});
    }

    // ── API: RESULTS ──────────────────────────────────────────────────────────
    if(method==='GET'&&pathname.startsWith('/api/results/')){
      const sess=validateSession(getSession(req));
      if(!sess)return err(res,'Not authenticated.',401);
      const profileId=sanitize(pathname.slice(13),40);
      if(sess.profileId!==profileId)return err(res,'Forbidden.',403);
      const profile=db.prepare('SELECT * FROM profiles WHERE id=?').get(profileId);
      if(!profile)return err(res,'Profile not found.',404);
      const round=curRound(profile);
      const rows=roundRows(profileId,round,'id,answers,created_at'); // current round only, never combined
      const result=computeResult(rows);
      // Owner sees only id + day of each response, never its answers, so they can hide spam.
      result.responses=rows.map((r,i)=>({id:r.id,n:i+1,day:new Date(r.created_at).toISOString().slice(0,10)}));
      // Tier gate on the server: below the unlock thresholds the owner must not be able to
      // read a single responder's answers from the API, whatever the UI shows.
      if(result.tier==='locked'){
        for(const k of ['signals','ranked','primary','secondary','tertiary','blindSpot'])result[k]=null;
      }else if(result.tier==='first_signals'){
        const p=result.primary;
        for(const k of ['signals','ranked','secondary','tertiary','blindSpot'])result[k]=null;
        result.primary=p?{signal:p.signal,label:p.label,label_tr:p.label_tr,icon:p.icon}:null;
      }else if(result.tier==='emerging'){
        for(const k of ['signals','ranked','secondary','tertiary','blindSpot'])result[k]=null;
      }
      // Owner's own guess: shown only once friends' results show (never while locked).
      // At first_signals only its label, matching what is shown of the friends' read.
      result.selfGuessed=!!profile.self_answers;
      result.selfRead=null;
      if(result.tier!=='locked'){
        const s=selfReadFor(profile);
        if(s){
          result.selfRead={signal:s.signal,label:s.label,label_tr:s.label_tr,icon:s.icon};
          if(result.tier!=='first_signals')result.selfRead.text=s.text;
        }
      }
      // Rounds: the current round number, closed rounds as label + count only, and when the
      // next round can start (needs ≥5 visible answers in this round and 7 days).
      result.round=round;
      result.pastRounds=pastRoundsOf(profile).map(x=>({round:x.round,label:x.label,n:x.n}));
      result.roundEligibleAt=roundEligibleAt(profile);
      result.roundEligible=!!(result.roundEligibleAt&&rows.length>=UNLOCK_THRESHOLDS.unlocked&&Date.now()>=result.roundEligibleAt);
      // What friends agree on: owner only, full-result tier only, from the round's fixed snapshot.
      result.agree=result.tier==='unlocked'?agreeFor(profile):null;
      track('result_viewed',{profileId,userId:sess.userId,language:profile.language});
      // v4.2 P1: normalizeMode on result response
      return json(res,{profile:{name:profile.name,mode:normalizeMode(profile.mode),shareId:profile.share_id,slug:profile.slug},result});
    }

    // ── API: SUBMIT RESPONSE ──────────────────────────────────────────────────
    if(method==='POST'&&pathname==='/api/responses'){
      if(!rateLimit(`resp:${hashIp(ip)}`,120,3600000))return err(res,'Too many submissions. Try again later.',429);
      const body=await parseBody(req);
      const profileId =sanitize(body.profileId||'',40);
      const sessionId =sanitize(body.sessionId||uid(),40);
      const refProfId =sanitize(body.refProfileId||'',40);
      const src       =sanitize(body.src||'',50);
      const lang      =sanitize(body.language||'en',10);
      const profile=db.prepare('SELECT * FROM profiles WHERE id=?').get(profileId);
      if(!profile)return err(res,'Profile not found.',404);
      // The owner must not answer their own profile: own known answers could be subtracted
      // from the aggregate to recover a friend's read below the anonymity floor.
      const os=validateSession(getSession(req)); if(os&&os.profileId===profileId)return err(res,'You can\'t answer about yourself. Use "Guess yourself first" on your results.',403);
      // v4.2 P3: Completed response requires min 6 of 7 structured answers.
      // IMPORTANT: answer validation MUST come before per-profile rate limit.
      // If rate limit fires first, a 5/7 attempt blocks legitimate retry for 1 hour.
      const va=validateAnyBank(getQuestionsForMode(profile.mode),body.answers||{});
      if(va.error)return err(res,va.error);
      const safe=va.safe;
      // Per-profile rate limit: only applied after answers are validated as complete.
      if(!rateLimit(`resp:${hashIp(ip)}:${profileId}`,4,3600000))return err(res,'You have already responded to this profile recently.',429);
      const round=curRound(profile);
      // De-dupe per round: the same browser session may answer again in a new round.
      if(db.prepare('SELECT 1 FROM responses WHERE profile_id=? AND session_id=? AND round=?').get(profileId,sessionId,round))return err(res,'You have already responded to this profile.',429);
      const today=db.prepare('SELECT COUNT(*) AS n FROM responses WHERE profile_id=? AND created_at>?').get(profileId,Date.now()-864e5).n; // all rounds
      if(today>=40)return err(res,'This profile has reached today\'s response limit.',429);
      // v4.2 P2: optional_note stored in DB column (Option B — deliberate persistence).
      // LD-03: never shown raw to owner. Internal only. Included in delete behavior.
      const optNote=''; // free-text notes are no longer collected (panel round 1)
      const responseId=uid();
      db.prepare('INSERT INTO responses(id,profile_id,session_id,answers,ref_profile_id,src,ip_hash,hidden,reported,optional_note,round,created_at)VALUES(?,?,?,?,?,?,?,0,0,?,?,?)').run(responseId,profileId,sessionId,JSON.stringify(safe),refProfId||null,src||null,hashIp(ip),optNote||null,round,Date.now());
      if(refProfId){
        db.prepare('INSERT OR IGNORE INTO referrals(id,share_id,referrer_profile_id,responder_session,src,converted,created_at)VALUES(?,?,?,?,?,0,?)').run(uid(),profile.share_id,refProfId,sessionId,src||null,Date.now());
      }
      track('response_submitted',{profileId,sessionId,language:lang,metadata:src?{src}:null});
      const count=roundCount(profileId,round);
      if(count>=AGREE_N)agreeSnapshot(db.prepare('SELECT * FROM profiles WHERE id=?').get(profileId));
      notifyOwner(profile,count);
      // The responder's own read, computed only from their own answers.
      const own=computeResult([{answers:safe}]).primary;
      return json(res,{ok:true,responseId,count,unlockAt:UNLOCK_THRESHOLDS.unlocked,yourRead:own?{label:own.label,label_tr:own.label_tr}:null},201);
    }

    // ── API: DELETE RESPONSE (owner) ──────────────────────────────────────────
    if(method==='DELETE'&&pathname.startsWith('/api/responses/')){
      const sess=validateSession(getSession(req));if(!sess)return err(res,'Not authenticated.',401);
      const responseId=sanitize(pathname.slice(15),40);
      const row=db.prepare('SELECT * FROM responses WHERE id=?').get(responseId);
      if(!row)return err(res,'Not found.',404);
      if(row.profile_id!==sess.profileId)return err(res,'Forbidden.',403);
      const own=db.prepare('SELECT round FROM profiles WHERE id=?').get(sess.profileId);
      if((row.round||1)!==curRound(own))return err(res,'Only answers in the current round can be hidden.',409);
      db.prepare('UPDATE responses SET hidden=1 WHERE id=?').run(responseId);
      return json(res,{ok:true});
    }

    // ── API: REPORT ───────────────────────────────────────────────────────────
    if(method==='POST'&&pathname==='/api/report'){
      if(!rateLimit(`report:${hashIp(ip)}`,10,3600000))return err(res,'Too many requests.',429);
      const body=await parseBody(req,4096);
      const responseId=sanitize(body.responseId||'',40);
      const reason    =sanitize(body.reason||'',300);
      const sessionId =sanitize(body.sessionId||'',40);
      const row=db.prepare('SELECT * FROM responses WHERE id=?').get(responseId);
      if(!row)return err(res,'Response not found.',404);
      if(row.reported)return json(res,{ok:true});
      db.prepare('UPDATE responses SET reported=1 WHERE id=?').run(responseId);
      db.prepare('INSERT INTO reports(id,response_id,reporter_session,reason,resolved,created_at)VALUES(?,?,?,?,0,?)').run(uid(),responseId,sessionId||null,reason||null,Date.now());
      return json(res,{ok:true});
    }

    // ── API: TRACK ────────────────────────────────────────────────────────────
    if(method==='POST'&&pathname==='/api/track'){
      if(!rateLimit(`track:${hashIp(ip)}`,200,3600000))return json(res,{ok:true});
      const body=await parseBody(req,2048);
      const allowed=new Set(['responder_started','question_answered','response_note','share_clicked','share_after_result','teaser_viewed','responder_converted','return_requested','result_unlocked','create_from_response','story_card_created','story_card_shared','story_shared','story_overlay_shown','link_copied','self_guess_started','self_guess_skipped','your_turn_viewed','your_turn_submitted','create_form_viewed','create_submit_tapped','whatsapp_clicked']); // server-only: profile_created, response_submitted, result_viewed, own_profile_created_after_response
      const event=sanitize(body.event||'',60);
      if(!allowed.has(event))return err(res,'Unknown event.');
      track(event,{profileId:sanitize(body.profileId||'',40),sessionId:sanitize(body.sessionId||'',40),userId:sanitize(body.userId||'',40),language:sanitize(body.language||'',10),platform:sanitize(body.platform||'',100),metadata:(body.metadata&&typeof body.metadata==='object'&&JSON.stringify(body.metadata).length<=512)?body.metadata:null});
      return json(res,{ok:true});
    }

    // ── API: REFERRAL CONVERT ─────────────────────────────────────────────────
    // Retired: attribution now happens server-side in POST /api/profile (was unauthenticated and spoofable).
    if(method==='POST'&&pathname==='/api/referral/convert'){
      return json(res,{ok:true});
    }

    // ── PNG PREVIEW IMAGES ───────────────────────────────────────────────────
    if(method==='GET'&&/^\/og\/[a-z_]+\.png$/.test(pathname)){
      const name=pathname.slice(4,-4);
      if(name!=='default'&&name!=='invite'&&!SIGNALS[name]){res.writeHead(404);return res.end('Not found');}
      try{
        const buf=fs.readFileSync(path.join(OG_DIR,name+'.png'));
        res.writeHead(200,{'Content-Type':'image/png','Content-Length':buf.length,'Cache-Control':'public, max-age=86400'});
        return res.end(buf);
      }catch{res.writeHead(404);return res.end('Not found');}
    }
    // ── ICONS, MANIFEST, BRAND ART (fixed whitelist, no directory access) ────
    if(method==='GET'&&Object.hasOwn(STATIC_FILES,pathname)){
      const [file,type,maxAge]=STATIC_FILES[pathname];
      try{
        const buf=fs.readFileSync(path.join(__dirname,file));
        res.writeHead(200,{'Content-Type':type,'Content-Length':buf.length,'Cache-Control':`public, max-age=${maxAge}`});
        return res.end(buf);
      }catch{res.writeHead(404);return res.end('Not found');}
    }
    if(method==='GET'&&pathname==='/favicon.ico'){
      res.writeHead(301,{Location:'/favicon-32.png'});return res.end();
    }
    if(method==='GET'&&pathname==='/og-default.png'){
      res.writeHead(301,{Location:'/og/default.png'});return res.end();
    }

    // ── OLD SVG FALLBACK (kept for old links) ────────────────────────────────
    if(method==='GET'&&pathname==='/og-default.svg'){
      const fallback=`<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <radialGradient id="bg" cx="50%" cy="0%" r="70%">
      <stop offset="0%" stop-color="#1e1830" stop-opacity="1"/>
      <stop offset="100%" stop-color="#0C0B10" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="630" fill="#0C0B10"/>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <text x="600" y="272" font-family="-apple-system,'Helvetica Neue',monospace" font-size="72"
    font-weight="200" letter-spacing="8" fill="#f0eeff" text-anchor="middle">TELL ME</text>
  <text x="600" y="368" font-family="-apple-system,'Helvetica Neue',monospace" font-size="72"
    font-weight="200" letter-spacing="8" fill="#f0eeff" text-anchor="middle">MORE</text>
  <text x="600" y="460" font-family="-apple-system,'Helvetica Neue',monospace" font-size="22"
    font-weight="300" letter-spacing="8" fill="#4a4870" text-anchor="middle">PERCEPTION INTELLIGENCE</text>
  <rect x="0" y="0" width="3" height="630" fill="#534AB7" opacity="0.6"/>
  <text x="48" y="50" font-family="-apple-system,monospace" font-size="14"
    font-weight="300" letter-spacing="8" fill="#2d2b3d">TMM</text>
</svg>`;
      res.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'public, max-age=86400'});
      return res.end(fallback);
    }

    // ── DYNAMIC OG SVG CARD ──────────────────────────────────────────────────
    // Kept for old links. Always renders the invite state (privacy, see ogImageFor).
    if(method==='GET'&&pathname.startsWith('/og/')&&pathname.endsWith('.svg')){
      const sid=sanitize(pathname.slice(4,pathname.length-4),20);
      const profile=db.prepare('SELECT * FROM profiles WHERE share_id=?').get(sid);
      if(!profile){res.writeHead(404);return res.end('Not found');}
      // Privacy: same rule as ogImageFor, always the invite state (no signal, no count).
      const svg=generateOgCard({
        name:profile.name, lang:profile.language||'en',
        mode:normalizeMode(profile.mode), // v4.2 P1: romance profiles render as dating
        signalKey:null, signalLabel:null, signalLabelTr:null,
        responseCount:0
      });
      res.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'public, max-age=300'});
      return res.end(svg);
    }

    res.writeHead(404,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'Not found'}));

  }catch(e){
    console.error('[ERR]',e.message);
    if(process.env.NODE_ENV!=='production')console.error(e.stack);
    json(res,{error:'Internal server error'},500);
  }
});

server.listen(PORT,'0.0.0.0',()=>{
  console.log(`[TMM] Server v4 running on port ${PORT} \u2014 ${BASE_URL}`);
  console.log(`[TMM] DB: ${require('./migrations.js').DB_PATH}`);
  console.log(`[TMM] Questions: ${require('./questions.js').coverageReport().total} (LD-06: should be 7) | Coverage: ${require('./questions.js').coverageReport().coverage}`);
  console.log(`[TMM] Question bank version: ${require('./questions.js').QUESTION_BANK_VERSION}`);
  console.log(`[TMM] Unlock thresholds: first_signals=${require('./questions.js').UNLOCK_THRESHOLDS.first_signals} / emerging=${require('./questions.js').UNLOCK_THRESHOLDS.emerging} / unlocked=${require('./questions.js').UNLOCK_THRESHOLDS.unlocked}`);
  console.log(`[TMM] Email: ${process.env.RESEND_API_KEY?'RESEND configured':'No RESEND_API_KEY \u2014 login links go to this log only'}`);
  console.log(`[TMM] Admin: ${BASE_URL}/admin`);
});

module.exports=server;
server.nudgeStuckProfiles=nudgeStuckProfiles; // for tests
