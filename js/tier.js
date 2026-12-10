/* Scout & Spray — shared TEST-ONLY tier state, 2026-10-21.
   There is no real account/login/payment system wired into this static site (the real backend --
   JWT auth, PayFast billing -- was built once already, in a past session, but that session's work
   was never saved anywhere persistent and no longer exists; see claude/site-progress-tracker.md).
   This file is a plain, client-side, localStorage-backed stand-in for "what tier is the current
   visitor on," so Eloise can review the real free/Pro/Elite experience on both the home page and
   My Farms today -- exactly the same honesty pattern as the existing "Preview this layer/section
   (testing)" links already elsewhere on this site: real-looking, but openly not a real security
   check, and anyone could set it. Never present this as if it were a real account system. Swap
   this module out (keeping the same get()/atLeast() shape so index.html/my-farms.html don't need
   to change) once the real backend exists again and real login sessions can set this instead.

   Shared here (one file) rather than duplicated per page, same as map-engine.js, because this is
   real logic (what counts as "at least this tier") that both pages must agree on identically --
   unlike the small per-page switcher UI/CSS, which follows this project's existing page-chrome
   convention of staying page-owned. */
const ScoutSprayTier = (function(){
  const KEY = 'scoutSprayTestTier';
  const LEVELS = { free: 0, pro: 1, elite: 2 };

  function get(){
    try{
      const v = localStorage.getItem(KEY);
      return (v === 'pro' || v === 'elite') ? v : 'free';
    }catch(e){
      return 'free'; // localStorage can throw (private browsing, blocked storage) -- fail to the safe/free default
    }
  }

  function set(tier){
    if(!(tier in LEVELS)) return;
    try{ localStorage.setItem(KEY, tier); }catch(e){ /* ignore -- same fail-safe as get() */ }
  }

  // atLeast(currentTier, requiredTier): does currentTier include everything requiredTier does?
  // e.g. atLeast('pro','free') -> true, atLeast('free','pro') -> false, atLeast('elite','pro') -> true.
  function atLeast(currentTier, requiredTier){
    return (LEVELS[currentTier] || 0) >= (LEVELS[requiredTier] || 0);
  }

  // Tester-code gate, added 2026-12-10 -- Eloise: free tier stays free for anyone, no code; Pro
  // and Elite now need a tester code first, "for now", so real feedback comes from people she's
  // actually invited into the beta rather than from anyone who finds the old open pill switcher.
  // Same honesty level as everything else in this file: a short list of plain-text codes in a
  // public JS file is not real security and anyone reading page source can find it -- it's a
  // beta-distribution filter, not an access-control system, and should never be presented as one.
  // One code unlocks BOTH Pro and Elite at once (sets tier all the way to 'elite', which atLeast()
  // already treats as including Pro) since Eloise wants feedback "on all fronts" from the same
  // testers, not separate codes gating one tier at a time.
  const TESTER_CODES = ['SCOUTBETA2026'];

  function redeem(code){
    const norm = (code || '').trim().toUpperCase();
    if(!norm) return false;
    if(TESTER_CODES.indexOf(norm) === -1) return false;
    set('elite');
    return true;
  }

  return { get, set, atLeast, redeem };
})();
