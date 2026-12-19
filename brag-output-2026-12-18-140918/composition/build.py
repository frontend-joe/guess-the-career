# Generates index.html for the vertical cut. The board markup repeats per scene,
# so it is generated rather than hand-copied.

QUESTION = "Leeds United and Newcastle United players (most appearances)"
FACES = [("J","JOE"),("S","SAM"),("P","PRIYA"),("D","DANNY")]
WIDTHS = [780 + i*24 for i in range(10)]   # taper, 780 → 996

def board(sc, named=None, speaking=None, dim=False, chips=False, faces=True, hidden_named=None, qband=True):
    named = named or {}          # rank -> (name, badge) visible from the start
    hidden_named = hidden_named or {}  # rank -> (name, badge) present but opacity 0
    rows = []
    for i in range(1, 11):
        w = WIDTHS[i-1]
        ig = ' data-layout-ignore' if sc == "s4" else ""
        inner = f'<div class="rung empty" id="{sc}-e{i}"><span class="rank"{ig}>{i}</span></div>'
        if i in named:
            n, b = named[i]
            inner += (f'<div class="rung named" id="{sc}-n{i}" style="opacity:1">'
                      f'<span class="pname">{n}</span><span class="badge">{b}</span></div>')
        if i in hidden_named:
            n, b = hidden_named[i]
            inner += (f'<div class="rung named" id="{sc}-n{i}" style="opacity:0">'
                      f'<span class="pname">{n}</span><span class="badge">{b}</span></div>')
        rows.append(f'<div class="rungwrap" data-layout-allow-safe-zone style="width:{w}px">{inner}</div>')
    chiphtml = ""
    if chips:
        chiphtml = (f'<div class="chiprow">'
                    f'<div class="chip hit" id="{sc}-chip1" data-layout-allow-safe-zone><b>SAM</b> Gary Speed</div>'
                    f'<div class="chip near" id="{sc}-chip2" data-layout-allow-safe-zone><b>YOU</b> Shearer</div>'
                    f'<div class="chip hit" id="{sc}-chip3" data-layout-allow-safe-zone><b>YOU</b> Batty</div></div>')
    else:
        chiphtml = '<div class="chiprow"></div>'
    facehtml = ""
    if faces:
        tiles = "".join(
            f'<div class="face{" speaking" if speaking == k else ""}">'
            f'<div class="fdisc">{d}</div><div class="fn">{n}</div></div>'
            for k, (d, n) in enumerate(FACES, start=1))
        facehtml = f'<div class="facerow">{tiles}</div>'
    qhtml = f'<div class="qband" data-layout-allow-safe-zone>{QUESTION}</div>' if qband else ""
    return (f'<div class="app{" dim" if dim else ""}" id="{sc}-app">'
            f'<div class="board">{"".join(rows)}</div>'
            f'{qhtml}{chiphtml}{facehtml}</div>')

CARDS = "".join(
    f'<div class="bigcard" id="s2-c{k}" data-layout-allow-safe-zone><div class="ring" id="s2-ring{k}"></div>'
    f'<div class="bigdisc">{d}</div><div class="bigname">{n}</div></div>'
    for k, (d, n) in enumerate(FACES, start=1))

ROWS = ["German centre-backs", "Southampton non-English strikers",
        "Serie A players named Paolo", "Welsh Nottingham Forest players"]
B1 = board("s1", faces=False)
B2 = board("s2", faces=False, dim=True, qband=False)
B3 = board("s3", chips=True, faces=False,
           hidden_named={1: ("GARY SPEED", "597"), 2: ("DAVID BATTY", "487")})
B4 = board("s4", faces=False, dim=True,
           named={1: ("GARY SPEED", "597"), 2: ("DAVID BATTY", "487")},
           hidden_named={7: ("JAMES MILNER", "190")})

ROWS_HTML = "".join(f'<div class="row" id="s5r{i+1}" data-layout-allow-safe-zone>{t}</div>' for i, t in enumerate(ROWS))

HTML = f'''<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1080, height=1920" />
    <title>Football Tenable — brag (vertical)</title>
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script>
    <style>
      @font-face {{
        font-family: "Russo One";
        font-style: normal; font-weight: 400; font-display: block;
        src: url("assets/fonts/russo-400.woff2") format("woff2");
      }}
      :root {{
        --bg: #0a0c10; --band: #191c23;
        --green-hi: #4ade80; --green-lo: #16a34a;
        --rung-hi: #2fbf6e; --rung-lo: #0f7437;
        --violet-hi: #8b5cf6; --violet-lo: #6d28d9;
        --gold: #fac738;
      }}
      * {{ box-sizing: border-box; }}
      body {{ margin: 0; background: var(--bg); color: #fff;
             font-family: system-ui, sans-serif; -webkit-font-smoothing: antialiased; }}
      #root {{ position: relative; width: 100%; height: 100%; overflow: hidden; }}
      .display {{ font-family: "Russo One", system-ui, sans-serif; }}

      /* ---------- background ---------- */
      #bg {{ position: absolute; inset: 0; background: var(--bg); overflow: hidden; }}
      #pitch {{ position: absolute; inset: -2%;
        background-image:
          repeating-linear-gradient(0deg, rgba(255,255,255,0.04) 0 1px, transparent 1px 120px),
          repeating-linear-gradient(90deg, rgba(255,255,255,0.04) 0 1px, transparent 1px 120px);
        -webkit-mask-image: radial-gradient(110% 80% at 50% 42%, #000 50%, transparent 100%);
        mask-image: radial-gradient(110% 80% at 50% 42%, #000 50%, transparent 100%); }}
      .bloom {{ position: absolute; border-radius: 50%; filter: blur(130px); opacity: 0.6; }}
      #bloomA {{ left: 300px; top: 180px; width: 720px; height: 720px;
        background: radial-gradient(circle, rgba(74,222,128,0.34), transparent 70%); }}
      #bloomB {{ left: -80px; top: 1080px; width: 680px; height: 680px;
        background: radial-gradient(circle, rgba(139,92,246,0.26), transparent 70%); }}

      .stage {{ position: absolute; inset: 0; }}

      /* ---------- headline block (top third) ---------- */
      .top {{ position: absolute; left: 0; right: 0; top: 302px; text-align: center; padding: 0 70px; }}
      .eyebrow {{ font-size: 32px; font-weight: 700; letter-spacing: 0.3em;
                  color: rgba(255,255,255,0.5); margin-bottom: 20px; }}
      h1.slam {{ font-size: 116px; line-height: 0.94; margin: 0; }}
      h1.say {{ font-size: 70px; line-height: 1.08; letter-spacing: -0.015em;
                font-weight: 700; margin: 0; }}
      .green {{ color: var(--green-hi); }}
      .glow {{ text-shadow: 0 0 46px rgba(74,222,128,0.5); }}

      /* ---------- the app, full frame ---------- */
      .app {{ position: absolute; left: 0; right: 0; top: 478px;
              display: flex; flex-direction: column; align-items: center; }}
      .app.dim {{ filter: brightness(0.62) saturate(0.9); }}
      .board {{ display: flex; flex-direction: column; align-items: center; gap: 9px; }}
      .rungwrap {{ position: relative; height: 80px; }}
      .rung {{ position: absolute; inset: 0; border-radius: 40px;
               display: flex; align-items: center; justify-content: center; gap: 18px;
               font-family: "Russo One", system-ui, sans-serif; color: #fff; }}
      .rung.empty {{ background: linear-gradient(180deg, var(--violet-hi), var(--violet-lo)); }}
      .rung.named {{ background: linear-gradient(180deg, var(--rung-hi), var(--rung-lo));
                     box-shadow: 0 0 44px -6px rgba(74,222,128,0.65); }}
      .rank {{ font-size: 34px; }}
      .pname {{ font-size: 40px; white-space: nowrap; }}
      .badge {{ font-size: 30px; background: rgba(0,0,0,0.26); border-radius: 22px; padding: 5px 20px; }}
      .qband {{ margin-top: 28px; width: 920px; text-align: center; font-size: 38px;
                font-weight: 700; line-height: 1.3; background: var(--band);
                border-radius: 26px; padding: 22px 28px; }}
      .chiprow {{ position: relative; margin-top: 20px; height: 64px; width: 100%; }}
      .chip {{ position: absolute; left: 50%; transform: translateX(-50%);
               font-size: 32px; border-radius: 32px; padding: 12px 28px;
               white-space: nowrap; opacity: 0; }}
      .chip b {{ font-weight: 800; margin-right: 10px; }}
      .chip.hit {{ background: rgba(34,197,94,0.2); color: #86efac; border: 1px solid rgba(74,222,128,0.5); }}
      .chip.near {{ background: rgba(250,199,56,0.16); color: #fcd34d; border: 1px solid rgba(250,199,56,0.45); }}
      .facerow {{ margin-top: 18px; display: flex; gap: 18px; justify-content: center; }}
      .face {{ position: relative; width: 200px; height: 128px; border-radius: 28px;
               background: rgba(255,255,255,0.055); border: 1px solid rgba(255,255,255,0.09);
               display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; }}
      .face.speaking {{ border-color: rgba(74,222,128,0.85); box-shadow: 0 0 30px -4px rgba(74,222,128,0.6); }}
      .face.speaking .fdisc {{ background: rgba(74,222,128,0.9); color: #06240f; }}
      .fdisc {{ width: 52px; height: 52px; border-radius: 50%; background: rgba(255,255,255,0.12);
                display: flex; align-items: center; justify-content: center; font-size: 26px; font-weight: 700; }}
      .fn {{ font-size: 28px; color: rgba(255,255,255,0.82); font-weight: 600; }}

      /* ---------- the room (scene 2) ---------- */
      .bigcards {{ position: absolute; left: 0; right: 0; top: 1432px;
                   display: flex; gap: 22px; justify-content: center; }}
      .bigcard {{ position: relative; width: 228px; height: 232px; border-radius: 34px;
                  background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.1);
                  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; }}
      .bigdisc {{ width: 84px; height: 84px; border-radius: 50%; background: rgba(255,255,255,0.13);
                  display: flex; align-items: center; justify-content: center; font-size: 38px; font-weight: 700; }}
      .bigname {{ font-size: 34px; font-weight: 600; color: rgba(255,255,255,0.88); }}
      .ring {{ position: absolute; inset: -4px; border-radius: 38px; border: 4px solid var(--green-hi);
               box-shadow: 0 0 40px -4px rgba(74,222,128,0.8); opacity: 0; }}

      /* ---------- discovery (scene 4) ---------- */
      .goldbanner {{ position: absolute; left: 90px; width: 900px; top: 790px;
                     border-radius: 36px; background: linear-gradient(180deg, #fde68a, var(--gold));
                     color: #1f1705; text-align: center; padding: 38px 32px 34px;
                     box-shadow: 0 36px 90px -20px rgba(250,199,56,0.6); }}
      .gt {{ font-size: 50px; font-weight: 900; letter-spacing: 0.08em; }}
      .gs {{ font-size: 34px; font-weight: 600; margin-top: 16px; opacity: 0.84; }}

      /* ---------- breadth (scene 5) ---------- */
      .bignum {{ font-size: 190px; line-height: 0.92; margin: 0; }}
      .bigword {{ font-size: 86px; line-height: 1; margin: 14px 0 0; letter-spacing: 0.04em; }}
      .ways {{ font-size: 40px; letter-spacing: 0.1em; font-weight: 700;
               color: rgba(255,255,255,0.68); margin-top: 34px; }}
      .rows {{ position: absolute; left: 90px; right: 90px; top: 900px;
               display: flex; flex-direction: column; gap: 20px; }}
      .row {{ border-radius: 22px; background: rgba(255,255,255,0.06);
              border: 1px solid rgba(255,255,255,0.09); padding: 26px 34px;
              font-size: 38px; color: rgba(255,255,255,0.9); text-align: center; }}

      /* ---------- outro ---------- */
      .outro {{ position: absolute; inset: 0; display: flex; flex-direction: column;
                align-items: center; justify-content: center; }}
      .mark {{ font-size: 124px; line-height: 1.04; text-align: center; }}
      .kick {{ font-size: 44px; color: rgba(255,255,255,0.76); margin-top: 56px; text-align: center; }}
      .plat {{ font-size: 34px; color: rgba(255,255,255,0.5); margin-top: 34px;
               letter-spacing: 0.3em; font-weight: 700; }}
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="brag" data-start="0" data-width="1080" data-height="1920" data-duration="23">
      <div id="bg">
        <div id="pitch" data-layout-allow-overflow></div>
        <div id="bloomA" class="bloom" data-layout-allow-overflow></div>
        <div id="bloomB" class="bloom" data-layout-allow-overflow></div>
      </div>

      <!-- SCENE 1 — name ten -->
      <section id="s1" class="clip" data-start="0" data-duration="4">
        <div class="stage" id="s1stage">
          <div class="top">
            <div class="eyebrow" id="s1eyebrow">FOOTBALL TENABLE</div>
            <h1 class="slam display" id="s1head">NAME TEN.</h1>
          </div>
          {B1}
        </div>
      </section>

      <!-- SCENE 2 — the room -->
      <section id="s2" class="clip" data-start="4" data-duration="3.2">
        <div class="stage" id="s2stage">
          <div class="top">
            <h1 class="say" id="s2head">Everyone sees and<br>hears each other.</h1>
          </div>
          {B2}
          <div class="bigcards">{CARDS}</div>
        </div>
      </section>

      <!-- SCENE 3 — the board fills -->
      <section id="s3" class="clip" data-start="7.2" data-duration="6.2">
        <div class="stage" id="s3stage">
          <div class="top">
            <h1 class="say" id="s3head">Shout.<br>The board fills.</h1>
          </div>
          {B3}
        </div>
      </section>

      <!-- SCENE 4 — new player discovered -->
      <section id="s4" class="clip" data-start="13.4" data-duration="3.2">
        <div class="stage" id="s4stage">
          <div class="top">
            <h1 class="say" id="s4head">Name one nobody<br>has ever named.</h1>
          </div>
          {B4}
          <div class="goldbanner" id="s4-gold">
            <div class="gt">NEW PLAYER DISCOVERED</div>
            <div class="gs">Nobody had ever recorded them.</div>
          </div>
        </div>
      </section>

      <!-- SCENE 5 — breadth -->
      <section id="s5" class="clip" data-start="16.6" data-duration="3.4">
        <div class="stage" id="s5stage">
          <div class="top" style="top: 392px">
            <h1 class="bignum display green glow" id="s5num">4,478</h1>
            <h2 class="bigword display" id="s5word">ROUNDS</h2>
            <div class="ways" id="s5sub">25 WAYS TO ASK</div>
          </div>
          <div class="rows">{ROWS_HTML}</div>
        </div>
      </section>

      <!-- SCENE 6 — wordmark -->
      <section id="s6" class="clip" data-start="20" data-duration="3">
        <div class="stage" id="s6stage">
          <div class="outro">
            <div class="mark display" id="s6mark">FOOTBALL<br><span class="green glow">TENABLE</span></div>
            <div class="kick" id="s6kick">Ten names. Four mates.<br>One phone.</div>
            <div class="plat" id="s6plat">ON IPHONE</div>
          </div>
        </div>
      </section>

      <!-- ---------- audio (carried over from the landscape cut, unchanged) ---------- -->
      <audio id="music" src="assets/music/happy-beats-business-moves-vol-9-by-ende-dot-app.mp3"
             data-start="0" data-duration="23" data-track-index="10"
             data-automation='{{"version":1,"lanes":[{{"target":"volume","points":[{{"t":0,"v":0}},{{"t":0.5,"v":0.85}},{{"t":13.5,"v":0.85}},{{"t":13.72,"v":0.5}},{{"t":15.8,"v":0.5}},{{"t":16.2,"v":0.85}},{{"t":22.1,"v":0.85}},{{"t":23,"v":0}}]}}]}}'></audio>

      <audio id="sfxTick1" src="assets/sfx/tick.ogg" data-start="1.07" data-track-index="11" data-volume="0.3"></audio>
      <audio id="sfxTick2" src="assets/sfx/tick.ogg" data-start="1.33" data-track-index="12" data-volume="0.26"></audio>
      <audio id="sfxTick3" src="assets/sfx/tick.ogg" data-start="1.60" data-track-index="13" data-volume="0.22"></audio>

      <audio id="sfxCard1" src="assets/sfx/tile.ogg" data-start="4.75" data-track-index="14" data-volume="0.3"></audio>
      <audio id="sfxCard2" src="assets/sfx/tile.ogg" data-start="5.01" data-track-index="15" data-volume="0.3"></audio>
      <audio id="sfxCard3" src="assets/sfx/tile.ogg" data-start="5.28" data-track-index="16" data-volume="0.3"></audio>
      <audio id="sfxCard4" src="assets/sfx/tile.ogg" data-start="5.54" data-track-index="17" data-volume="0.3"></audio>
      <audio id="sfxRing"  src="assets/sfx/whoosh.ogg" data-start="5.80" data-track-index="18" data-volume="0.26"></audio>

      <audio id="sfxChip1" src="assets/sfx/whoosh.ogg" data-start="7.92" data-track-index="19" data-volume="0.3"></audio>
      <audio id="sfxHit1"  src="assets/sfx/correct.ogg" data-start="8.44" data-track-index="20" data-volume="0.72"></audio>
      <audio id="sfxChip2" src="assets/sfx/whoosh.ogg" data-start="9.40" data-track-index="21" data-volume="0.24"></audio>
      <audio id="sfxMiss"  src="assets/sfx/tick.ogg" data-start="9.66" data-track-index="22" data-volume="0.3"></audio>
      <audio id="sfxChip3" src="assets/sfx/whoosh.ogg" data-start="10.88" data-track-index="23" data-volume="0.3"></audio>
      <audio id="sfxHit2"  src="assets/sfx/correct.ogg" data-start="11.60" data-track-index="24" data-volume="0.66"></audio>

      <audio id="sfxGold"  src="assets/sfx/discovery.ogg" data-start="13.70" data-track-index="25" data-volume="0.82"></audio>
      <audio id="sfxHit3"  src="assets/sfx/correct.ogg" data-start="15.81" data-track-index="26" data-volume="0.5"></audio>

      <audio id="sfxRow1" src="assets/sfx/tile.ogg" data-start="17.60" data-track-index="27" data-volume="0.26"></audio>
      <audio id="sfxRow2" src="assets/sfx/tile.ogg" data-start="17.91" data-track-index="28" data-volume="0.26"></audio>
      <audio id="sfxRow3" src="assets/sfx/tile.ogg" data-start="18.22" data-track-index="29" data-volume="0.26"></audio>
      <audio id="sfxRow4" src="assets/sfx/tile.ogg" data-start="18.53" data-track-index="31" data-volume="0.26"></audio>

      <audio id="sfxLogo" src="assets/sfx/hit.ogg" data-start="20.02" data-track-index="30" data-volume="0.78"></audio>
    </div>

    <script>
      const tl = gsap.timeline({{ paused: true }});

      /* the blooms breathe with the bed */
      gsap.set(["#bloomA", "#bloomB"], {{ transformOrigin: "50% 50%" }});
      tl.to("#bloomA", {{ scale: 1.1, opacity: 0.8, duration: 1.05, ease: "sine.inOut", repeat: -1, yoyo: true }}, 0);
      tl.to("#bloomB", {{ scale: 1.08, opacity: 0.76, duration: 1.3, ease: "sine.inOut", repeat: -1, yoyo: true }}, 0.4);

      /* ===== SCENE 1 — name ten (0 – 4.0) ===== */
      /* The board is on screen AT FRAME 0: that frame is the thumbnail every
         social player shows before anyone presses play. */
      tl.set("#s1head", {{ opacity: 0, scale: 1.14, transformOrigin: "50% 50%" }}, 0);
      tl.set("#s1eyebrow", {{ opacity: 0, y: 14 }}, 0);
      tl.to("#s1eyebrow", {{ opacity: 1, y: 0, duration: 0.4, ease: "power3.out" }}, 0.5);
      /* beat-locked 1.07 — headline and the rung cascade land together */
      tl.to("#s1head", {{ opacity: 1, scale: 1, duration: 0.5, ease: "power4.out" }}, 1.07);
      for (let i = 1; i <= 10; i++) {{
        tl.fromTo("#s1-e" + i, {{ opacity: 0.22, y: 30 }},
          {{ opacity: 1, y: 0, duration: 0.34, ease: "power3.out" }}, 1.07 + (i - 1) * 0.085);
      }}
      tl.to("#s1stage", {{ opacity: 0, duration: 0.26, ease: "power2.in" }}, 3.74);

      /* ===== SCENE 2 — the room (4.0 – 7.2) ===== */
      tl.set("#s2stage", {{ opacity: 0 }}, 4.0);
      tl.set("#s2head", {{ opacity: 0, y: 28 }}, 4.0);
      tl.to("#s2stage", {{ opacity: 1, duration: 0.22 }}, 4.0);
      tl.to("#s2head", {{ opacity: 1, y: 0, duration: 0.5, ease: "power3.out" }}, 4.2);
      /* beat-grid: cards in two pairs, 0.26s inside a pair */
      [4.75, 5.01, 5.28, 5.54].forEach(function (t, i) {{
        tl.fromTo("#s2-c" + (i + 1), {{ opacity: 0, y: 34, scale: 0.9 }},
          {{ opacity: 1, y: 0, scale: 1, duration: 0.36, ease: "back.out(1.8)" }}, t);
      }});
      /* beat-locked 6.34 — somebody starts talking */
      tl.to("#s2-ring3", {{ opacity: 1, duration: 0.3, ease: "power2.out" }}, 5.80);
      tl.to("#s2-ring3", {{ opacity: 0.55, duration: 0.42, ease: "sine.inOut", yoyo: true, repeat: 1 }}, 6.34);
      tl.to("#s2stage", {{ opacity: 0, duration: 0.26, ease: "power2.in" }}, 6.94);

      /* ===== SCENE 3 — the board fills (7.2 – 13.4) ===== */
      tl.set("#s3stage", {{ opacity: 0 }}, 7.2);
      tl.set("#s3head", {{ opacity: 0, y: 28 }}, 7.2);
      tl.to("#s3stage", {{ opacity: 1, duration: 0.2 }}, 7.2);
      tl.to("#s3head", {{ opacity: 1, y: 0, duration: 0.5, ease: "power3.out" }}, 7.4);

      function flip(rank, at) {{
        tl.to("#s3-n" + rank, {{ opacity: 1, duration: 0.3, ease: "power2.out" }}, at);
        tl.fromTo("#s3-e" + rank, {{ opacity: 1 }}, {{ opacity: 0, duration: 0.3, ease: "power2.out" }}, at);
        tl.fromTo("#s3-n" + rank, {{ scale: 0.9 }}, {{ scale: 1, duration: 0.44, ease: "back.out(2.2)" }}, at);
      }}
      function say(chip, at, life) {{
        tl.fromTo(chip, {{ opacity: 0, y: 34 }}, {{ opacity: 1, y: 0, duration: 0.26, ease: "power3.out" }}, at);
        tl.to(chip, {{ opacity: 0, duration: 0.28, ease: "power2.in" }}, at + life);
      }}
      say("#s3-chip1", 7.92, 1.4);
      flip(1, 8.44);                 /* beat-locked 8.44 */
      say("#s3-chip2", 9.40, 1.4);   /* a near miss that does not stick */
      tl.to("#s3-chip2", {{ x: 10, duration: 0.07, repeat: 3, yoyo: true, ease: "none" }}, 9.66);
      say("#s3-chip3", 10.88, 1.4);
      flip(2, 11.60);                /* beat-locked 11.60 */
      tl.to("#s3stage", {{ opacity: 0, duration: 0.26, ease: "power2.in" }}, 13.14);

      /* ===== SCENE 4 — new player discovered (13.4 – 16.6) ===== */
      tl.set("#s4stage", {{ opacity: 0 }}, 13.4);
      tl.set("#s4head", {{ opacity: 0, y: 28 }}, 13.4);
      tl.to("#s4stage", {{ opacity: 1, duration: 0.2 }}, 13.4);
      tl.to("#s4head", {{ opacity: 1, y: 0, duration: 0.5, ease: "power3.out" }}, 13.5);
      /* beat-locked 13.70 — the gold drops across the board */
      tl.fromTo("#s4-gold", {{ opacity: 0, y: -46, scale: 0.88 }},
        {{ opacity: 1, y: 0, scale: 1, duration: 0.5, ease: "back.out(1.7)" }}, 13.70);
      /* the rung it was hiding turns green as the banner lifts away */
      tl.to("#s4-n7", {{ opacity: 1, duration: 0.3 }}, 15.81);
      tl.to("#s4-e7", {{ opacity: 0, duration: 0.3 }}, 15.81);
      tl.to("#s4-gold", {{ opacity: 0, y: -30, duration: 0.38, ease: "power2.in" }}, 15.86);
      tl.to("#s4stage", {{ opacity: 0, duration: 0.26, ease: "power2.in" }}, 16.34);

      /* ===== SCENE 5 — breadth (16.6 – 20.0) ===== */
      tl.set("#s5stage", {{ opacity: 0 }}, 16.6);
      tl.set("#s5num", {{ opacity: 0, scale: 1.12, transformOrigin: "50% 50%" }}, 16.6);
      tl.set("#s5word", {{ opacity: 0, y: 18 }}, 16.6);
      tl.set("#s5sub", {{ opacity: 0, y: 16 }}, 16.6);
      tl.to("#s5stage", {{ opacity: 1, duration: 0.2 }}, 16.6);
      /* beat-locked 16.86 */
      tl.to("#s5num", {{ opacity: 1, scale: 1, duration: 0.45, ease: "power4.out" }}, 16.86);
      tl.to("#s5word", {{ opacity: 1, y: 0, duration: 0.38, ease: "power3.out" }}, 17.08);
      tl.to("#s5sub", {{ opacity: 1, y: 0, duration: 0.35, ease: "power3.out" }}, 17.3);
      /* beat-grid: rows every other half-beat, then the full set holds */
      [17.60, 17.91, 18.22, 18.53].forEach(function (t, i) {{
        tl.fromTo("#s5r" + (i + 1), {{ opacity: 0, y: 26 }},
          {{ opacity: 1, y: 0, duration: 0.34, ease: "power3.out" }}, t);
      }});
      tl.to("#s5stage", {{ opacity: 0, duration: 0.26, ease: "power2.in" }}, 19.74);

      /* ===== SCENE 6 — wordmark (20.0 – 23.0) ===== */
      tl.set("#s6stage", {{ opacity: 0 }}, 20.0);
      tl.set("#s6mark", {{ opacity: 0, scale: 1.16, transformOrigin: "50% 50%" }}, 20.0);
      tl.set("#s6kick", {{ opacity: 0, y: 24 }}, 20.0);
      tl.set("#s6plat", {{ opacity: 0, y: 16 }}, 20.0);
      tl.to("#s6stage", {{ opacity: 1, duration: 0.2 }}, 20.0);
      /* beat-locked 20.02 — the logo hit */
      tl.to("#s6mark", {{ opacity: 1, scale: 1, duration: 0.5, ease: "power4.out" }}, 20.02);
      tl.to("#s6kick", {{ opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }}, 20.54);
      tl.to("#s6plat", {{ opacity: 1, y: 0, duration: 0.4, ease: "power3.out" }}, 20.85);

      window.__timelines["brag"] = tl;
    </script>
  </body>
</html>
'''
open("index.html", "w").write(HTML)
print("wrote", len(HTML), "bytes")
