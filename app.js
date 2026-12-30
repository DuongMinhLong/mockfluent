/* MockFluent — local mock-interview prototype.
   No backend, no analytics, no API keys. Speech synthesis/recognition are browser Web Speech APIs when available. */
(function () {
  "use strict";

  const DATA = window.MOCKFLUENT;
  if (!DATA) return;
  const { ROLE_META, ROUNDS, ROLE_BANKS, KW_LABELS } = DATA;

  const $ = (id) => document.getElementById(id);
  const els = {
    setupView: $("setupView"), interviewView: $("interviewView"), summaryView: $("summaryView"), appShell: $("appShell"),
    startBtn: $("startInterview"), setupSample: $("setupSampleQuestion"),
    qCounter: $("qCounter"), progressDots: $("progressDots"), qRoleLabel: $("qRoleLabel"), qRoundLabel: $("qRoundLabel"), exitBtn: $("exitSession"),
    interviewerState: $("interviewerState"), replayBtn: $("replayQuestion"),
    questionFocus: $("qFocus"), questionText: $("questionText"), questionTip: $("questionTip"),
    micBtn: $("micBtn"), micLabel: $("micLabel"), answerTimer: $("answerTimer"), answerInput: $("answerInput"), micHint: $("micHint"),
    liveCount: $("liveCount"), answerError: $("answerError"), scoreBtn: $("scoreBtn"), sampleBtn: $("sampleBtn"),
    feedbackPanel: $("feedbackPanel"), scorePlaceholder: $("scorePlaceholder"), feedbackContent: $("feedbackContent"), feedbackActions: $("feedbackActions"), nextBtn: $("nextBtn"), retryBtn: $("retryBtn"), followBtn: $("followBtn"),
    followupBox: $("followupBox"), followupText: $("followupText"), followupLabel: $("followupLabel"), answerPanel: document.querySelector(".answer-panel")
  };

  const synth = typeof window.speechSynthesis !== "undefined" ? window.speechSynthesis : null;
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const hasTTS = !!synth && typeof window.SpeechSynthesisUtterance !== "undefined";
  const hasSTT = !!SpeechRec;

  const state = {
    roleKey: "backend", roundKey: "technical", questions: [], qIndex: 0, answers: {},
    recording: false, recognition: null, recordStart: 0, voiceSeconds: 0, timerId: null,
    hasVoiceTiming: false, answerMode: "typed", speaking: false, followCtx: null, followupActive: false
  };

  const roundLabels = { quick: "Quick pitch", technical: "Technical behavioural", full: "Full loop" };

  // ---------- basic text helpers ----------
  function escapeHtml(v) {
    return String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function normalize(text) { return String(text).toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim(); }
  function getWords(text) { return text.match(/[A-Za-z]+(?:['’][A-Za-z]+)*/g) || []; }
  function formatClock(sec) {
    const n = Math.max(0, Math.floor(sec));
    return String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
  }
  function countWordsNow() { return getWords(els.answerInput.value).length; }
  function updateCount() {
    const n = countWordsNow();
    els.liveCount.textContent = n + (n === 1 ? " word" : " words");
  }
  function showError(message) { els.answerError.textContent = message; els.answerError.classList.add("show"); }
  function clearError() { els.answerError.textContent = ""; els.answerError.classList.remove("show"); }
  function kwLabel(k) { return KW_LABELS[k] || k.replace(/-/g, " "); }

  // ---------- transparent local scoring engine ----------
  function keywordVariants(kw) {
    const k = kw.toLowerCase();
    const out = new Set([k]);
    const add = (v) => { if (v && v.length >= 3) out.add(v); };
    if (k.endsWith("ies") && k.length > 4) add(k.slice(0, -3) + "y");
    if (k.endsWith("ied") && k.length > 4) add(k.slice(0, -3) + "y");
    if (k.endsWith("ed") && k.length > 4) { const b = k.slice(0, -2); add(b); if (b.endsWith("at") || b.endsWith("iz")) add(b + "e"); }
    if (k.endsWith("ing") && k.length > 5) { const b = k.slice(0, -3); add(b); add(b + "e"); }
    if (k.endsWith("s") && !k.endsWith("ss") && k.length > 3) add(k.slice(0, -1));
    if (k.endsWith("e") && k.length > 4) add(k.slice(0, -1));
    if (k.endsWith("ance") || k.endsWith("ence")) add(k.slice(0, -4));
    if (k.endsWith("able") || k.endsWith("ible")) add(k.slice(0, -3));
    return Array.from(out).filter((x) => x.length >= 3);
  }
  function keywordPresent(normalized, kw) {
    return keywordVariants(kw).some((v) => new RegExp("\\b" + v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).test(normalized));
  }

  const FILLER_SINGLE = ["um", "umm", "uh", "uhh", "erm", "er"];
  const FILLER_PHRASES = ["you know", "i mean", "kind of", "sort of", "stuff like that", "basically", "actually", "literally"];
  const CONNECTORS = ["because", "so", "then", "after", "before", "first", "finally", "for example", "as a result", "however", "therefore", "instead", "which"];
  const RESULT_MARKERS = /\b(reduced|reduction|dropped|lowered|decreased|increased|improved|improvement|cut|saved|boosted|grew|achieved|delivered|launched|resolved|prevented|accelerated|doubled|tripled|resulted|led to|as a result|outcome|impact|faster|fewer|more efficient|without extra|no repeat|no customer data lost|on time)\b/i;
  const NUMBER_RE = /\b\d[\d,.]*\s*(?:%|percent|percentage points|ms|s|sec|secs|seconds?|minutes?|mins?|hours?|days?|weeks?|months?|years?|users?|customers?|requests?|records?|rows?|queries?|invoices?|campaigns?|x|million|billion|k|mb|gb|tb|dollars?)?/gi;
  const WORD_NUMBER_RE = /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)\s+(?:percent|times|minutes?|hours?|days?|weeks?|months?|years?|seconds?|users?|customers?|requests?|records?|rows?|invoices?|campaigns?)\b/gi;

  function findActions(normalized) {
    const verbs = ["built", "designed", "implemented", "developed", "wrote", "created", "led", "coordinated", "organized", "managed", "migrated", "refactored", "optimized", "optimised", "fixed", "debugged", "tested", "deployed", "launched", "analyzed", "analysed", "automated", "configured", "profiled", "indexed", "added", "introduced", "proposed", "negotiated", "trained", "mentored", "documented", "investigated", "identified", "measured", "monitored", "tracked", "cleaned", "validated", "reproduced", "reviewed", "presented", "explained", "recommended", "changed", "switched", "owned", "paired", "studied", "simplified", "removed", "cached", "traced", "rolled", "disabled", "reconciled", "defined", "asked", "applied", "showed"];
    return verbs.filter((v) => new RegExp("\\b" + v + "\\b").test(normalized));
  }

  function evaluateAnswer(text, question, options) {
    const opts = options || {};
    const norm = normalize(text);
    const words = getWords(text);
    const wordCount = words.length;
    const lowerWords = words.map((w) => w.toLowerCase());

    // Filler language and buzzwords.
    const fillerCounts = {};
    FILLER_SINGLE.forEach((f) => {
      const m = norm.match(new RegExp("\\b" + f + "\\b", "g"));
      if (m) fillerCounts[f] = m.length;
    });
    FILLER_PHRASES.forEach((f) => {
      const m = norm.match(new RegExp("\\b" + f.replace(/\s+/g, "\\s+") + "\\b", "g"));
      if (m) fillerCounts[f] = m.length;
    });
    const fillerCount = Object.values(fillerCounts).reduce((a, b) => a + b, 0);
    const fillerDensity = wordCount ? (fillerCount / wordCount) * 100 : 0;

    // STAR story signals.
    const situation = /\b(when|while|during|at my|in my|at the|last year|previously|our team|we had|there was|one (?:day|week|month)|in \d{4}|at [a-z]+ company|in a project|our company|my previous|my last|in my last|at work|at university)\b/i.test(norm);
    const task = /\b(i was responsible|my role|my job|i had to|we needed to|we had to|needed to|asked to|tasked|goal was|objective|i decided to|i wanted to|i chose to|i was asked|i was given|was responsible for|my first task|the goal|i owned)\b/i.test(norm);
    const actions = findActions(norm);
    const actionCount = actions.length;
    const result = RESULT_MARKERS.test(norm);
    const rawNumbers = (text.match(NUMBER_RE) || []).concat(text.match(WORD_NUMBER_RE) || []);
    const numbers = rawNumbers.map((n) => n.trim()).filter((n) => n.length > 0);

    let structure = 0;
    if (situation) structure += 4;
    if (task) structure += 5;
    if (actionCount === 1) structure += 4; else if (actionCount === 2) structure += 7; else if (actionCount >= 3) structure += 8;
    if (result) { structure += 5; if (numbers.length > 0) structure += 3; }
    structure = Math.min(25, structure);

    // Relevance: role-language coverage + evidence.
    const keywordsHit = [];
    const keywordsMissing = [];
    (question.keywords || []).forEach((kw) => { if (keywordPresent(norm, kw)) keywordsHit.push(kw); else keywordsMissing.push(kw); });
    const keywordTotal = (question.keywords || []).length || 1;
    const coverage = keywordsHit.length / keywordTotal;
    const evidence = numbers.length >= 2 ? 7 : (numbers.length === 1 ? 4 : 0);
    const relevance = Math.min(25, Math.round(coverage * 18) + evidence);

    // Clarity: length suitability, filler habits, vocabulary variety.
    const idealMin = opts.idealMin || 60;
    const idealMax = opts.idealMax || 175;
    let lengthBase;
    if (wordCount < 15) lengthBase = 4;
    else if (wordCount < idealMin * 0.65) lengthBase = 9;
    else if (wordCount < idealMin) lengthBase = 18;
    else if (wordCount <= idealMax) lengthBase = 25;
    else if (wordCount <= idealMax * 1.35) lengthBase = 21;
    else if (wordCount <= idealMax * 1.8) lengthBase = 15;
    else lengthBase = 10;
    const fillerDeduction = Math.min(9, Math.round(fillerDensity * 2.4));
    const uniqueRatio = wordCount ? new Set(lowerWords).size / wordCount : 0;
    const diversityDeduction = wordCount >= 35 && uniqueRatio < 0.42 ? 3 : 0;
    const clarity = Math.max(0, Math.min(25, lengthBase - fillerDeduction - diversityDeduction));

    // Delivery: voice pace if measured; otherwise a clearly-labelled text estimate.
    let delivery;
    let wpm = null;
    let paceNote = "";
    if (opts.mode === "voice" && opts.voiceSeconds >= 3) {
      wpm = Math.round(wordCount / (opts.voiceSeconds / 60));
      let paceScore;
      if (wpm >= 105 && wpm <= 170) { paceScore = 15; paceNote = "comfortable pace"; }
      else if ((wpm >= 90 && wpm < 105) || (wpm > 170 && wpm <= 190)) { paceScore = 12; paceNote = wpm < 105 ? "slightly slow" : "slightly fast"; }
      else if ((wpm >= 75 && wpm < 90) || (wpm > 190 && wpm <= 215)) { paceScore = 8; paceNote = wpm < 90 ? "slow" : "fast"; }
      else { paceScore = 5; paceNote = wpm < 75 ? "very slow (or long pauses)" : "very fast"; }
      const fillerScore = Math.max(0, 10 - Math.min(10, fillerCount * 2 + Math.floor(fillerDensity * 2)));
      delivery = paceScore + fillerScore;
    } else {
      const connectorHits = CONNECTORS.filter((c) => new RegExp("\\b" + c.replace(/\s+/g, "\\s+") + "\\b").test(norm)).length;
      const connectorBonus = connectorHits >= 3 ? 4 : (connectorHits === 2 ? 2 : (connectorHits === 1 ? 1 : 0));
      const typedFillerDeduction = Math.min(8, fillerCount * 2 + Math.floor(fillerDensity * 2));
      const punctuationBonus = /[.!?]/.test(text) && wordCount >= 30 ? 1 : 0;
      delivery = Math.max(0, Math.min(25, 20 - typedFillerDeduction + connectorBonus + punctuationBonus));
    }

    const total = structure + relevance + clarity + delivery;
    const band = total >= 82 ? { label: "Strong signal — keep polishing the details", color: "#25d6b2", key: "strong" }
      : total >= 68 ? { label: "Solid foundation — make your result sharper", color: "#6ec9ff", key: "good" }
      : total >= 52 ? { label: "Good raw material — give it a clearer structure", color: "#ffbd59", key: "mid" }
      : { label: "Early draft — build one clear story", color: "#ff9c8d", key: "early" };

    // Coaching: what worked.
    const wins = [];
    if (situation && task) wins.push("You gave enough context to understand the situation and what was at stake.");
    else if (situation) wins.push("You opened with useful context about when and where this happened.");
    if (actionCount >= 3) wins.push("You showed ownership with " + actionCount + " concrete action verbs (" + actions.slice(0, 4).join(", ") + ").");
    else if (actionCount >= 1) wins.push("You named concrete actions such as “" + actions[0] + "”.");
    if (result && numbers.length > 0) wins.push("You backed up the outcome with evidence: " + numbers.slice(0, 3).join(", ") + ".");
    else if (result) wins.push("You closed with an outcome rather than stopping after the tasks.");
    if (coverage >= 0.55) wins.push("You used role-relevant language: " + keywordsHit.slice(0, 5).map(kwLabel).join(", ") + ".");
    if (wordCount >= idealMin && wordCount <= idealMax + 5) wins.push("Your answer length sits in a comfortable interview range (" + wordCount + " words).");
    if (fillerCount === 0 && wordCount >= 30) wins.push("You kept filler language out of the answer, which makes it sound more prepared.");
    if (total >= 80) wins.push("This is close to an answer you could use in a real interview after adding your own details.");
    if (!wins.length) {
      if (wordCount >= 15) wins.push("You gave us something to work with: a " + wordCount + "-word answer that we can now sharpen.");
      else wins.push("You made a start. The next step is simply to add a concrete example.");
    }

    // Coaching: sharpen next, ordered by score impact.
    const grow = [];
    if (!situation || !task) grow.push("Open with one context sentence: where this happened, what your responsibility was and what was at stake.");
    if (actionCount < 2) grow.push("Show ownership with two or three specific actions you personally took. Use “I designed…”, “I built…”, “I fixed…” rather than only “we”.");
    if (!result) grow.push("Finish with the result: what changed because of you? Use a before-and-after number if you can.");
    else if (numbers.length === 0) grow.push("Quantify the outcome — latency fell by how much, how many users benefited, or how many hours were saved?");
    if (wordCount < idealMin - 15) grow.push("Add one more concrete detail from the action or result. Aim for roughly " + idealMin + "–" + Math.min(150, idealMax) + " words" + (idealMax > 150 ? ", or about 60–100 seconds spoken." : "."));
    else if (wordCount > idealMax * 1.3) grow.push("Tighten the answer to roughly " + Math.round(idealMin * 1.25) + "–" + Math.round(idealMax * 0.9) + " words. Lead with the headline result, then keep only details that explain your actions.");
    if (fillerCount > 0) {
      const fillerNames = Object.keys(fillerCounts).map((k) => "“" + k + "” ×" + fillerCounts[k]).join(", ");
      grow.push("Replace filler language with a silent pause: you used " + fillerNames + ". In a real interview, a short pause sounds more confident than “um” or “basically”.");
    }
    if (opts.mode === "voice" && wpm !== null) {
      if (wpm < 90) grow.push("Your approximate pace was " + wpm + " words/min (" + paceNote + "). Re-record and keep the answer moving; aim for 105–170 words/min without rushing.");
      else if (wpm > 215) grow.push("Your approximate pace was " + wpm + " words/min (" + paceNote + "). Slow down substantially: breathe, pause between ideas and land the key numbers and result words.");
      else if (wpm > 190) grow.push("Your approximate pace was " + wpm + " words/min (" + paceNote + "). Slow down slightly and land the key numbers and result words.");
    }
    if (keywordsMissing.length > 0 && coverage < 0.67) grow.push("Connect the story to what this role listens for. Relevant ideas you could make explicit: " + keywordsMissing.slice(0, 3).map(kwLabel).join(", ") + ".");
    if (!grow.length) grow.push("Stretch rep: deliver this again in 60–90 seconds without notes. Keep the numbers crisp while sounding conversational, and smile when you land the result.");

    return {
      questionId: question.id, prompt: question.prompt,
      transcript: text.trim(), mode: opts.mode === "voice" && wpm !== null ? "voice" : "typed",
      total, band,
      dimensions: {
        structure: { label: "Structure & storytelling", score: structure, max: 25, color: "#25d6b2" },
        relevance: { label: "Relevance & evidence", score: relevance, max: 25, color: "#ffbd59" },
        clarity: { label: "Clarity & concision", score: clarity, max: 25, color: "#6ec9ff" },
        delivery: { label: opts.mode === "voice" && wpm !== null ? "Delivery & pace" : "Delivery & expression (text estimate)", score: delivery, max: 25, color: "#ff9c8d" }
      },
      metrics: {
        wordCount, voiceSeconds: opts.mode === "voice" && wpm !== null ? Math.round(opts.voiceSeconds * 10) / 10 : null, wpm,
        fillerCount, fillerDensity: Math.round(fillerDensity * 10) / 10, fillerCounts,
        star: { situation, task, actionCount, actions: actions.slice(0, 8), result, quantified: numbers.length > 0 }, numbers: numbers.slice(0, 6),
        keywordsHit: keywordsHit.map(kwLabel), keywordsMissing: keywordsMissing.map(kwLabel), keywordsHitRaw: keywordsHit, keywordsMissingRaw: keywordsMissing, coverage: Math.round(coverage * 100),
        uniqueRatio: Math.round(uniqueRatio * 100)
      },
      strengths: wins.slice(0, 5), improvements: grow.slice(0, 4)
    };
  }

  // ---------- Vietnam-first coaching layer ----------
  function buildVietnameseCoach(result) {
    const m = result.metrics;
    const good = [];
    const need = [];
    if (m.star.situation && m.star.task) good.push("Bạn đã mở đầu có bối cảnh và nêu rõ phần mình phụ trách — người phỏng vấn theo dõi được câu chuyện.");
    else if (m.star.situation) good.push("Bạn đã có câu mở đầu tạo bối cảnh cho câu chuyện.");
    else need.push("Mở đầu bằng một câu bối cảnh: việc này xảy ra khi nào, ở đâu và bạn phụ trách phần gì.");
    if (m.star.actionCount >= 3) good.push("Bạn nêu " + m.star.actionCount + " động từ hành động cụ thể (" + m.star.actions.slice(0, 3).join(", ") + "), cho thấy quyền sở hữu công việc.");
    else if (m.star.actionCount >= 1) good.push("Bạn đã nêu hành động cá nhân như “" + m.star.actions[0] + "”; hãy kể thêm một–hai bước cụ thể nữa để phần “bạn đã làm gì” dày hơn.");
    else need.push("Kể rõ hai–ba việc bạn trực tiếp làm, dùng “Tôi đã thiết kế…”, “Tôi đã sửa…” thay vì chỉ nói “chúng tôi”.");
    if (m.star.result && m.numbers.length > 0) good.push("Bạn đã chốt bằng kết quả có số liệu: " + m.numbers.slice(0, 3).join(", ") + ".");
    else if (m.star.result) need.push("Bạn có nói tới kết quả nhưng chưa có con số. Hãy thêm mức giảm/tăng, số người dùng hoặc thời gian tiết kiệm được.");
    else need.push("Câu trả lời đang dừng ở hành động. Hãy chốt bằng kết quả: sau việc bạn làm, điều gì thay đổi và thay đổi bao nhiêu?");
    if (m.fillerCount > 0) {
      const names = Object.keys(m.fillerCounts).map((k) => "“" + k + "”").join(", ");
      need.push("Có " + m.fillerCount + " từ đệm/lấp đầy (" + names + "). Hãy thay bằng một khoảng lặng ngắn; im lặng nghe tự tin hơn “ừm”.");
    } else if (m.wordCount >= 30) {
      good.push("Không xuất hiện từ đệm rõ ràng — câu nói sạch và dễ theo dõi hơn.");
    }
    if (m.wpm !== null) {
      if (m.wpm >= 105 && m.wpm <= 170) good.push("Tốc độ nói xấp xỉ " + m.wpm + " từ/phút, nằm trong vùng dễ nghe cho phỏng vấn tiếng Anh.");
      else if (m.wpm < 105) need.push("Tốc độ xấp xỉ " + m.wpm + " từ/phút (" + (m.wpm < 75 ? "khá chậm hoặc có khoảng dừng dài" : "hơi chậm") + "). Giữ mạch đều hơn, mục tiêu khoảng 105–170 từ/phút.");
      else need.push("Tốc độ xấp xỉ " + m.wpm + " từ/phút (" + (m.wpm > 215 ? "quá nhanh" : "hơi nhanh") + "). Chậm lại một nhịp và nhấn vào các con số, kết quả quan trọng.");
    } else {
      need.push("Bạn đang trả lời bằng bàn phím nên điểm Delivery chỉ là ước lượng từ chữ. Hãy thử lại bằng micro để đo tốc độ nói và từ đệm thật.");
    }
    if (m.coverage < 67 && m.keywordsMissing.length > 0) need.push("Nối câu chuyện với điều vai trò này cần: " + m.keywordsMissing.slice(0, 3).join(", ") + ". Bạn có thể nhắc công cụ, lựa chọn hoặc kết quả liên quan một cách tự nhiên.");
    if (m.wordCount < 45) need.push("Câu trả lời còn ngắn (" + m.wordCount + " từ). Mục tiêu 60–150 từ hoặc khoảng 60–100 giây nói để đủ chi tiết mà không lan man.");
    else if (m.wordCount > 220) need.push("Câu trả lời khá dài (" + m.wordCount + " từ). Hãy vào thẳng kết quả, rồi chỉ giữ những chi tiết làm rõ hành động của bạn.");
    if (!need.length) need.push("Chưa thấy lỗi lớn theo bốn tiêu chí của prototype. Bước luyện tiếp theo: nói lại tự nhiên không nhìn mẫu và thử thêm câu hỏi đào sâu của Alex.");
    return { good: good.slice(0, 3), need: need.slice(0, 3) };
  }

  // ---------- guided follow-up probe (deterministic, disclosed as prototype behaviour) ----------
  function chooseFollowUp(result) {
    const m = result.metrics;
    if (!m.star.result) {
      return {
        type: "outcome", label: "Land the outcome",
        prompt: "You told me what you did. Now land the outcome: what changed after your actions, and what evidence would convince a hiring manager?",
        tipShort: "Tell me what changed and why it matters.",
        keywords: ["result", "resulted", "reduced", "increased", "improved", "saved", "faster", "impact", "changed", "enabled", "delivered", "launched", "cut", "prevented", "percent", "from", "before", "after", "users", "hours", "minutes", "cost", "errors"]
      };
    }
    if (m.numbers.length === 0) {
      return {
        type: "quantify", label: "Quantify the evidence",
        prompt: "You mentioned an outcome. Make it concrete for me: what number, percentage or before-and-after change proves it?",
        tipShort: "Put a number on the before and after.",
        keywords: ["percent", "number", "from", "to", "before", "after", "reduced", "increased", "improved", "saved", "measured", "users", "hours", "minutes", "days", "times"]
      };
    }
    if (m.star.actionCount < 2) {
      return {
        type: "ownership", label: "Clarify ownership",
        prompt: "It sounds like the team delivered this together. Which parts did you personally own, and what exactly did you do?",
        tipShort: "Separate your contribution from the team's.",
        keywords: ["owned", "personally", "built", "designed", "implemented", "led", "wrote", "fixed", "decided", "responsible", "created", "my"]
      };
    }
    if (m.wordCount < 50) {
      return {
        type: "detail", label: "Add a concrete moment",
        prompt: "Give me one concrete moment from that story. What did you do first, and what happened next?",
        tipShort: "Walk me through one specific action step by step.",
        keywords: ["first", "then", "after", "next", "because", "so", "finally", "built", "fixed", "changed", "decided", "tested", "measured"]
      };
    }
    if (m.coverage < 67 && m.keywordsMissingRaw && m.keywordsMissingRaw.length) {
      return {
        type: "role", label: "Connect it to the role",
        prompt: "Connect that story more explicitly to this role. Where did " + m.keywordsMissing.slice(0, 2).join(" or ") + " show up, and what decision or trade-off did you make?",
        tipShort: "Name the role-relevant detail and the trade-off.",
        keywords: m.keywordsMissingRaw.concat(["because", "decided", "trade-off", "chose", "measured"])
      };
    }
    return {
      type: "reflection", label: "Show how you think",
      prompt: "Imagine you faced the same situation again with more experience. What would you do differently, and why?",
      tipShort: "Give one specific change and your reasoning.",
      keywords: ["would", "instead", "different", "differently", "because", "avoid", "improve", "next time", "learned", "change", "decision", "better", "earlier"]
    };
  }

  function evaluateFollowUp(text, probe, options) {
    const opts = options || {};
    const norm = normalize(text);
    const words = getWords(text);
    const wordCount = words.length;
    const lowerWords = words.map((w) => w.toLowerCase());
    const fillerCounts = {};
    FILLER_SINGLE.forEach((f) => { const m = norm.match(new RegExp("\\b" + f + "\\b", "g")); if (m) fillerCounts[f] = m.length; });
    FILLER_PHRASES.forEach((f) => { const m = norm.match(new RegExp("\\b" + f.replace(/\s+/g, "\\s+") + "\\b", "g")); if (m) fillerCounts[f] = m.length; });
    const fillerCount = Object.values(fillerCounts).reduce((a, b) => a + b, 0);
    const fillerDensity = wordCount ? fillerCount / wordCount * 100 : 0;
    const hits = probe.keywords.filter((k) => keywordPresent(norm, k));
    const coverage = probe.keywords.length ? hits.length / probe.keywords.length : 0;
    const numbers = (text.match(NUMBER_RE) || []).concat(text.match(WORD_NUMBER_RE) || []).map((n) => n.trim()).filter(Boolean);
    const actions = findActions(norm);
    let directness;
    if (probe.type === "reflection") directness = Math.min(40, Math.round(coverage * 40));
    else if (probe.type === "outcome" || probe.type === "quantify") directness = Math.min(40, (numbers.length > 0 ? 24 : 10) + Math.min(16, hits.length * 3 + Math.round(coverage * 8)));
    else directness = Math.min(40, Math.round(coverage * 34) + (numbers.length > 0 ? 6 : 0));
    let specificity;
    if (probe.type === "reflection") {
      const concreteMatches = norm.match(/\b(?:document|write|record|communicate|talk|align|discuss|delegate|automate|measure|test|check|plan|schedule|ask|review|prepare|simplify|split|prioriti[sz]e|deploy|rollback|monitor|log|pair|mentor|train|learn|read|create|build|design|set|track|share|flag|escalate|break|avoid|improve)\w*/g) || [];
      const reasons = norm.match(/\b(?:because|so that|which would|to avoid|to improve|in order to|that way|therefore|as a result)\b/g) || [];
      const concreteScore = Math.min(12, concreteMatches.length >= 2 ? 12 : (concreteMatches.length === 1 ? 8 : 0));
      const reasonScore = Math.min(8, reasons.length >= 2 ? 8 : (reasons.length === 1 ? 5 : 0));
      const lengthScore = wordCount >= 25 ? 10 : (wordCount >= 15 ? 6 : 2);
      specificity = Math.min(30, concreteScore + reasonScore + lengthScore);
    } else {
      const evidencePoints = numbers.length > 0 ? 10 : (probe.type === "quantify" ? 0 : (RESULT_MARKERS.test(norm) ? 7 : 0));
      const evidenceRich = numbers.length > 0 && (probe.type === "outcome" || probe.type === "quantify") ? 5 : 0;
      const actionPoints = actions.length >= 3 ? 10 : (actions.length >= 1 ? 6 : 0);
      const lengthScore = wordCount >= 30 ? 10 : (wordCount >= 18 ? 6 : 2);
      specificity = Math.min(30, evidencePoints + evidenceRich + actionPoints + lengthScore);
    }
    let delivery; let wpm = null; let paceNote = "";
    if (opts.mode === "voice" && opts.voiceSeconds >= 3) {
      wpm = Math.round(wordCount / (opts.voiceSeconds / 60));
      let paceScore;
      if (wpm >= 105 && wpm <= 170) { paceScore = 18; paceNote = "comfortable pace"; }
      else if ((wpm >= 90 && wpm < 105) || (wpm > 170 && wpm <= 190)) { paceScore = 14; paceNote = wpm < 105 ? "slightly slow" : "slightly fast"; }
      else if ((wpm >= 75 && wpm < 90) || (wpm > 190 && wpm <= 215)) { paceScore = 9; paceNote = wpm < 90 ? "slow" : "fast"; }
      else { paceScore = 5; paceNote = wpm < 75 ? "very slow (or long pauses)" : "very fast"; }
      const fillerScore = Math.max(0, 12 - Math.min(12, fillerCount * 2 + Math.floor(fillerDensity * 2)));
      delivery = paceScore + fillerScore;
    } else {
      const connectorHits = CONNECTORS.filter((c) => new RegExp("\\b" + c.replace(/\s+/g, "\\s+") + "\\b").test(norm)).length;
      const bonus = connectorHits >= 3 ? 4 : (connectorHits === 2 ? 2 : (connectorHits === 1 ? 1 : 0));
      const ded = Math.min(9, fillerCount * 2 + Math.floor(fillerDensity * 2));
      delivery = Math.max(0, Math.min(30, 24 - ded + bonus + (/[.!?]/.test(text) && wordCount >= 18 ? 1 : 0)));
    }
    const total = directness + specificity + delivery;
    const band = total >= 82 ? { label: "Excellent follow-up — direct and concrete", color: "#25d6b2" } : total >= 65 ? { label: "Good follow-up — one more detail would land it", color: "#6ec9ff" } : total >= 48 ? { label: "Partly there — answer the probe more directly", color: "#ffbd59" } : { label: "Needs another try — too little evidence yet", color: "#ff9c8d" };
    const wins = [];
    const grow = [];
    if (coverage >= 0.5) wins.push("You directly addressed what Alex probed instead of repeating the whole first answer.");
    if (numbers.length > 0) wins.push("You added concrete evidence: " + numbers.slice(0, 3).join(", ") + ".");
    if (actions.length >= 2) wins.push("You named specific actions: " + actions.slice(0, 4).join(", ") + ".");
    if (wordCount >= 22 && wordCount <= 110) wins.push("Your follow-up is focused at " + wordCount + " words.");
    if (fillerCount === 0 && wordCount >= 15) wins.push("No filler language in this shorter take.");
    if (!wins.length) wins.push("You gave a short follow-up we can build on.");
    if (directness < 18) grow.push("The probe asked: “" + probe.tipShort + "” Lead with that answer in your first sentence.");
    if (probe.type === "quantify" && numbers.length === 0) grow.push("You still have not given a number. Try a before → after pair: “It went from X to Y” or “about N percent”.");
    if (probe.type === "outcome" && !RESULT_MARKERS.test(norm)) grow.push("Name the concrete change or outcome your actions produced.");
    if (actions.length < 1 && specificity < 20) grow.push("Add one specific action you personally took so the follow-up does not stay abstract.");
    if (wordCount < 18) grow.push("Give one or two full sentences — aim for roughly 25–80 words in a follow-up.");
    if (wordCount > 140) grow.push("Keep a follow-up tighter than the main answer. Aim for 30–100 words and stop after the evidence.");
    if (fillerCount > 0) grow.push("You used " + fillerCount + " filler/hedging expression(s) here. Pause silently and state the result directly.");
    if (opts.mode === "voice" && wpm !== null) {
      if (wpm < 90) grow.push("Your follow-up pace was about " + wpm + " words/min (" + paceNote + "). Aim for a steadier 105–170.");
      else if (wpm > 190) grow.push("Your follow-up pace was about " + wpm + " words/min (" + paceNote + "). Slow down so the number lands.");
    }
    if (!grow.length) grow.push(probe.type === "reflection" ? "Stretch rep: deliver this follow-up in 25–40 words with one concrete behaviour change and your reason, no notes." : (probe.type === "role" || probe.type === "ownership" ? "Stretch rep: deliver this follow-up in 25–40 words with one ownership action and one role-relevant detail, no notes." : "Stretch rep: deliver this follow-up in 25–40 words with the number at the end and no notes."));
    return {
      probeType: probe.type, probeLabel: probe.label, prompt: probe.prompt, transcript: text.trim(), mode: opts.mode === "voice" && wpm !== null ? "voice" : "typed", total, band,
      dimensions: { directness: { label: "Directness to the probe", score: directness, max: 40, color: "#25d6b2" }, specificity: { label: "Specificity & evidence", score: specificity, max: 30, color: "#ffbd59" }, delivery: { label: opts.mode === "voice" && wpm !== null ? "Delivery & pace" : "Delivery & expression (text estimate)", score: delivery, max: 30, color: "#6ec9ff" } },
      metrics: { wordCount, voiceSeconds: opts.mode === "voice" && wpm !== null ? Math.round(opts.voiceSeconds * 10) / 10 : null, wpm, fillerCount, fillerCounts, numbers: numbers.slice(0, 5), actions: actions.slice(0, 6), hits: hits.map(kwLabel), coverage: Math.round(coverage * 100) },
      strengths: wins.slice(0, 3), improvements: grow.slice(0, 3)
    };
  }

  // ---------- speech synthesis: the interviewer's voice ----------
  function pickEnglishVoice() {
    if (!synth) return null;
    const voices = synth.getVoices ? synth.getVoices() : [];
    const english = voices.filter((v) => /^en([-_]|$)/i.test(v.lang || ""));
    if (!english.length) return null;
    const preferred = ["Google US English", "Samantha", "Aria", "Jenny", "Microsoft Aria", "Microsoft Jenny", "Microsoft Zira", "Daniel", "Google UK English Female"];
    for (const name of preferred) {
      const hit = english.find((v) => (v.name || "").includes(name));
      if (hit) return hit;
    }
    return english.find((v) => /en-US/i.test(v.lang)) || english[0];
  }
  function setSpeakingUI(on) {
    state.speaking = on;
    els.replayBtn.classList.toggle("playing", on);
  }
  function stopSpeaking() {
    if (synth) { try { synth.cancel(); } catch (err) { /* no-op */ } }
    setSpeakingUI(false);
  }
  function speakQuestion() {
    if (!hasTTS || !state.questions.length) return;
    stopSpeaking();
    const q = currentQuestion();
    const followMode = state.followupActive && state.followCtx;
    const spokenText = followMode ? state.followCtx.probe.prompt : q.prompt;
    try {
      const utter = new SpeechSynthesisUtterance(spokenText);
      const voice = pickEnglishVoice();
      if (voice) utter.voice = voice;
      utter.lang = (voice && voice.lang) || "en-US";
      utter.rate = 0.94;
      utter.pitch = 1.03;
      utter.volume = 1;
      utter.onstart = () => { setSpeakingUI(true); els.interviewerState.textContent = followMode ? "Asking a follow-up…" : "Asking the question…"; };
      utter.onend = () => { setSpeakingUI(false); if (!state.recording) els.interviewerState.textContent = "Your turn. Take a breath, then answer in English."; };
      utter.onerror = () => { setSpeakingUI(false); if (!state.recording) els.interviewerState.textContent = "Read the question above, then answer when ready."; };
      synth.speak(utter);
    } catch (err) {
      els.interviewerState.textContent = "Read the question above, then answer when ready.";
    }
  }

  // ---------- microphone dictation: browser SpeechRecognition ----------
  function resetVoiceUI() {
    els.micBtn.classList.remove("recording");
    els.answerInput.classList.remove("listening");
    els.answerTimer.textContent = "00:00";
    if (hasSTT) els.micLabel.textContent = "Answer with voice";
  }
  function clearVoiceTimer() { if (state.timerId) { window.clearInterval(state.timerId); state.timerId = null; } }
  function finishVoice(manual) {
    if (!state.recording) return;
    state.recording = false;
    if (state.voiceSeconds >= 3 && els.answerInput.value.trim()) {
      state.hasVoiceTiming = true;
      state.answerMode = "voice";
    }
    clearVoiceTimer();
    els.micBtn.classList.remove("recording");
    els.answerInput.classList.remove("listening");
    if (els.micLabel) els.micLabel.textContent = "Record again";
    els.interviewerState.textContent = "Answer captured. Review the transcript, then score it.";
    if (manual !== false) els.micHint.textContent = "Recording stopped. You can edit the transcript before scoring.";
  }
  function stopVoice(manual) {
    if (!state.recording) return;
    if (state.recordStart) state.voiceSeconds = Math.max(1, (Date.now() - state.recordStart) / 1000);
    try { if (state.recognition) state.recognition.stop(); } catch (err) { /* no-op */ }
    finishVoice(manual);
  }
  function startVoice() {
    if (!hasSTT) return;
    stopSpeaking();
    clearError();
    try {
      const rec = new SpeechRec();
      state.recognition = rec;
      state.hasVoiceTiming = false;
      state.answerMode = "voice";
      const existing = els.answerInput.value.trim();
      const base = existing ? existing + " " : "";
      rec.lang = "en-US";
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.onstart = () => {
        state.recording = true;
        state.recordStart = Date.now();
        state.voiceSeconds = 0;
        els.micBtn.classList.add("recording");
        els.answerInput.classList.add("listening");
        els.micLabel.textContent = "Stop & keep transcript";
        els.interviewerState.textContent = "Listening… speak naturally in English.";
        els.micHint.textContent = "Recording… aim for 60–120 seconds. Press “Stop & keep transcript” when you finish. Auto-stop at 2:00.";
        state.timerId = window.setInterval(() => {
          const elapsed = (Date.now() - state.recordStart) / 1000;
          els.answerTimer.textContent = formatClock(elapsed);
          if (elapsed >= 120) stopVoice(true);
        }, 200);
      };
      rec.onresult = (event) => {
        let finalText = "";
        let interim = "";
        for (let i = 0; i < event.results.length; i++) {
          const r = event.results[i];
          if (r.isFinal) finalText += r[0].transcript + " "; else interim += r[0].transcript;
        }
        els.answerInput.value = (base + finalText + interim).replace(/\s+/g, " ").trim();
        updateCount();
      };
      rec.onerror = (event) => {
        if (!event || event.error === "aborted") return;
        if (event.error === "no-speech") els.micHint.textContent = "I didn’t catch any speech. Try again or type your answer below.";
        else if (event.error === "not-allowed" || event.error === "service-not-allowed") els.micHint.textContent = "Microphone permission was blocked. Allow it in the browser or type your answer below.";
        else if (event.error === "network") els.micHint.textContent = "The browser’s speech service could not be reached. You can type your answer instead — scoring still works.";
        else if (event.error === "audio-capture") els.micHint.textContent = "No microphone was detected. Check your input device or type your answer.";
        else els.micHint.textContent = "Voice input stopped unexpectedly. You can try again or type your answer.";
      };
      rec.onend = () => {
        if (state.recording) {
          if (state.recordStart) state.voiceSeconds = Math.max(1, (Date.now() - state.recordStart) / 1000);
          finishVoice(false);
        }
      };
      rec.start();
      state.answerMode = "voice";
    } catch (err) {
      state.recording = false;
      resetVoiceUI();
      els.micHint.textContent = "Voice input could not start (" + (err && err.name ? err.name : "browser") + "). Type your answer instead — everything else still works.";
    }
  }
  function toggleMic() {
    if (!hasSTT) return;
    if (state.recording) stopVoice(true); else startVoice();
  }

  function populateMicSupport() {
    if (hasSTT) {
      els.micBtn.disabled = false;
      els.micLabel.textContent = "Answer with voice";
      els.micHint.textContent = "Microphone dictation uses your browser’s speech recognition. Speak English; press stop when done, then review the transcript.";
    } else {
      els.micBtn.disabled = true;
      els.micBtn.setAttribute("aria-disabled", "true");
      els.micLabel.textContent = "Voice input unavailable here";
      els.micHint.textContent = "Microphone dictation needs a browser such as Chrome or Edge with speech recognition enabled. No problem — type your answer below; scoring works the same.";
    }
  }

  // ---------- session flow ----------
  function currentQuestion() { return state.questions[state.qIndex]; }
  function selectedValue(name) { const el = document.querySelector('input[name="' + name + '"]:checked'); return el ? el.value : null; }

  function buildQuestions(roleKey, roundKey) {
    const bank = ROLE_BANKS[roleKey].questions;
    return ROUNDS[roundKey].indices.map((i) => bank[i]).filter(Boolean);
  }

  function showOnly(view) {
    [els.setupView, els.interviewView, els.summaryView].forEach((v) => v.classList.toggle("hidden", v !== view));
  }

  function clearFollowupUI() {
    state.followCtx = null;
    state.followupActive = false;
    els.followupBox.classList.add("hidden");
    els.followupBox.classList.remove("answered");
    els.answerPanel.classList.remove("followup-active");
    els.followBtn.classList.remove("hidden");
    els.scoreBtn.disabled = false;
    els.scoreBtn.innerHTML = 'Score my answer <span aria-hidden="true">→</span>';
    els.micBtn.disabled = !hasSTT;
    els.sampleBtn.classList.remove("hidden");
  }

  function updateSetupPreview() {
    const role = selectedValue("role") || "backend";
    const q = ROLE_BANKS[role].questions[2];
    els.setupSample.textContent = "“" + q.prompt + "”";
  }

  function startInterview() {
    const role = selectedValue("role") || "backend";
    const round = selectedValue("round") || "technical";
    stopAllMedia();
    state.roleKey = role; state.roundKey = round;
    state.questions = buildQuestions(role, round);
    state.qIndex = 0; state.answers = {};
    showOnly(els.interviewView);
    els.appShell.scrollIntoView({ behavior: "smooth", block: "start" });
    loadQuestion(true);
  }

  function stopAllMedia() {
    stopSpeaking();
    if (state.recording) stopVoice(false);
    clearVoiceTimer();
  }

  function resetFeedbackPlaceholder() {
    els.feedbackContent.classList.add("hidden");
    els.feedbackContent.innerHTML = "";
    els.feedbackActions.classList.add("hidden");
    els.scorePlaceholder.classList.remove("hidden");
  }

  function loadQuestion(autoSpeak) {
    stopAllMedia();
    clearFollowupUI();
    resetFeedbackPlaceholder();
    clearError();
    const q = currentQuestion();
    const meta = ROLE_META[state.roleKey];
    const total = state.questions.length;
    els.qCounter.textContent = "Question " + (state.qIndex + 1) + " of " + total;
    els.progressDots.innerHTML = state.questions.map((_, i) => '<i class="' + (i === state.qIndex ? "active" : (i < state.qIndex ? "done" : "")) + '"></i>').join("");
    els.qRoleLabel.textContent = meta.label;
    els.qRoundLabel.textContent = roundLabels[state.roundKey];
    els.questionFocus.textContent = q.focus;
    els.questionText.textContent = q.prompt;
    els.questionTip.textContent = "Interviewer is listening for: " + q.tip;
    els.answerInput.value = "";
    els.answerInput.placeholder = "Type your answer in English, or use the microphone. A strong behavioural answer is usually 60–150 words.";
    els.answerInput.classList.remove("listening");
    state.recording = false; state.hasVoiceTiming = false; state.answerMode = "typed"; state.voiceSeconds = 0; state.recordStart = 0;
    resetVoiceUI();
    updateCount();
    els.interviewerState.textContent = hasTTS ? "Getting ready to ask question " + (state.qIndex + 1) + "…" : "Read the question, then answer when ready.";
    els.replayBtn.disabled = !hasTTS;
    els.replayBtn.title = hasTTS ? "Read the question aloud" : "Speech synthesis is not available in this browser";
    populateMicSupport();
    if (autoSpeak && hasTTS) window.setTimeout(speakQuestion, 260);
  }

  function resetAnswerForRetry() {
    stopAllMedia();
    clearError();
    els.answerInput.classList.remove("listening");
    state.recording = false; state.hasVoiceTiming = false; state.answerMode = "typed"; state.voiceSeconds = 0; state.recordStart = 0;
    // Deliberate practice: keep the previous draft in the box so the learner edits and improves it instead of starting blank.
    clearFollowupUI();
    resetVoiceUI(); updateCount(); populateMicSupport(); resetFeedbackPlaceholder();
    els.interviewerState.textContent = "Edit your previous draft using the coach’s notes, then score it again. Your new attempt will be compared with the last one.";
    els.answerInput.focus();
    try { els.answerInput.setSelectionRange(els.answerInput.value.length, els.answerInput.value.length); } catch (err) { /* no-op */ }
  }

  function startFollowUp() {
    if (!state.followCtx) return;
    stopAllMedia(); clearError();
    state.followupActive = true;
    const probe = state.followCtx.probe;
    els.followupLabel.textContent = probe.label;
    els.followupText.textContent = probe.prompt;
    els.followupBox.classList.remove("hidden", "answered");
    els.answerPanel.classList.add("followup-active");
    els.answerInput.value = "";
    els.answerInput.classList.remove("listening");
    state.recording = false; state.hasVoiceTiming = false; state.answerMode = "typed"; state.voiceSeconds = 0; state.recordStart = 0;
    resetVoiceUI(); updateCount(); populateMicSupport();
    els.scoreBtn.disabled = false;
    els.scoreBtn.innerHTML = 'Score follow-up <span aria-hidden="true">→</span>';
    els.sampleBtn.classList.add("hidden");
    els.micHint.textContent = hasSTT ? "Answer the follow-up out loud: one or two specific sentences. The sample answer is hidden for this step." : "Type a focused follow-up answer: one or two specific sentences. The sample answer is hidden for this step.";
    els.interviewerState.textContent = "Follow-up: " + probe.tipShort;
    els.feedbackActions.classList.add("hidden");
    els.answerInput.placeholder = "Answer Alex’s follow-up in one or two specific sentences…";
    els.answerInput.focus({ preventScroll: true });
    if (hasTTS) window.setTimeout(speakQuestion, 240);
  }

  function exitSession() {
    stopAllMedia();
    showOnly(els.setupView);
  }

  // ---------- feedback rendering ----------
  function metricRow(key, dim) {
    const pct = Math.round((dim.score / dim.max) * 100);
    return '<div class="metric-row"><div class="metric-top"><span>' + escapeHtml(dim.label) + '</span><strong>' + dim.score + ' / ' + dim.max + '</strong></div><div class="metric-bar"><i style="width:' + pct + '%;--bar-color:' + dim.color + '"></i></div></div>';
  }

  function renderFeedback(result) {
    const d = result.dimensions;
    const q = currentQuestion();
    els.scorePlaceholder.classList.add("hidden");
    els.feedbackContent.classList.remove("hidden");
    els.feedbackActions.classList.remove("hidden");
    els.followBtn.classList.toggle("hidden", !!result.followup);
    const outline = q.outline.map((row) => '<li><b>' + escapeHtml(row[0]) + '</b>' + escapeHtml(row[1]) + '</li>').join("");
    let note = 'Scored locally from ' + result.metrics.wordCount + ' ' + (result.metrics.wordCount === 1 ? "word" : "words") + '. ';
    if (result.mode === "voice") note += 'Voice timing: ' + result.metrics.voiceSeconds + 's · approximate pace ' + result.metrics.wpm + ' words/min.';
    else note += 'Delivery is a text-based estimate. Use microphone mode to measure approximate speaking pace and fillers.';
    const viCoach = buildVietnameseCoach(result);
    const deltaHtml = typeof result.delta === "number" && result.delta !== 0
      ? '<span class="score-delta' + (result.delta < 0 ? ' down' : '') + '">' + (result.delta > 0 ? '▲ +' + result.delta : '▼ ' + result.delta) + ' points vs previous attempt</span>'
      : (typeof result.delta === "number" ? '<span class="score-delta">● Same score as previous attempt</span>' : '');
    let followupHtml = "";
    if (result.followup) {
      const f = result.followup.result;
      const p = result.followup.probe;
      followupHtml = '<div class="followup-result"><div class="fr-head"><span class="fr-icon" aria-hidden="true">↳</span><h5>Follow-up debrief · ' + escapeHtml(p.label) + '</h5><strong>' + f.total + ' / 100</strong></div>' +
        '<p class="fr-prompt">“' + escapeHtml(p.prompt) + '”</p>' +
        '<div class="fr-metrics"><div class="fr-metric"><span>Directness</span><strong>' + f.dimensions.directness.score + ' / 40</strong></div><div class="fr-metric"><span>Specificity</span><strong>' + f.dimensions.specificity.score + ' / 30</strong></div><div class="fr-metric"><span>' + (f.mode === "voice" ? "Delivery & pace" : "Delivery · text est.") + '</span><strong>' + f.dimensions.delivery.score + ' / 30</strong></div></div>' +
        '<ul>' + f.strengths.slice(0, 2).map((s) => '<li class="good">✓ ' + escapeHtml(s) + '</li>').join("") + f.improvements.slice(0, 2).map((s) => '<li class="next">↗ ' + escapeHtml(s) + '</li>').join("") + '</ul>' +
        '<p class="score-note" style="margin:8px 0 0">' + escapeHtml(f.band.label) + ' · Follow-up scored separately; your main score above stays the first-answer score.</p></div>';
    }
    els.feedbackContent.innerHTML =
      '<div class="score-head"><div class="score-ring" style="--score-color:' + result.band.color + '"><strong>' + result.total + '</strong><small>OUT OF 100</small></div><div><div class="sc-label">Answer scorecard</div><h4 class="sc-title">' + escapeHtml(result.band.label) + '</h4><p class="sc-sub">' + escapeHtml(ROLE_META[state.roleKey].label) + ' · question ' + (state.qIndex + 1) + '</p>' + deltaHtml + '</div></div>' +
      '<div class="metric-list">' + metricRow("structure", d.structure) + metricRow("relevance", d.relevance) + metricRow("clarity", d.clarity) + metricRow("delivery", d.delivery) + '</div>' +
      '<div class="coach-vi"><h5><i>VI</i> Coach tiếng Việt <small>giải thích thêm, không thay điểm</small></h5>' + viCoach.good.map((s) => '<p><b>✓ Được:</b> ' + escapeHtml(s) + '</p>').join("") + viCoach.need.map((s) => '<p class="need"><b>↗ Cải thiện:</b> ' + escapeHtml(s) + '</p>').join("") + '</div>' +
      '<div class="coach-box wins"><h5><span>✓</span> What worked</h5><ul>' + result.strengths.slice(0, 3).map((s) => '<li>' + escapeHtml(s) + '</li>').join("") + '</ul></div>' +
      '<div class="coach-box grow"><h5><span>↗</span> Sharpen next</h5><ul>' + result.improvements.slice(0, 3).map((s) => '<li>' + escapeHtml(s) + '</li>').join("") + '</ul></div>' +
      '<details class="outline-box"><summary>Suggested STAR skeleton for this question <span>+</span></summary><ul>' + outline + '</ul></details>' + followupHtml +
      '<p class="score-note">' + escapeHtml(note) + ' Prototype heuristic — not a hiring prediction or official test score.</p>';
    els.nextBtn.innerHTML = state.qIndex === state.questions.length - 1 ? 'View my interview report <span aria-hidden="true">→</span>' : 'Next question <span aria-hidden="true">→</span>';
    if (window.matchMedia("(max-width: 920px)").matches) window.setTimeout(() => els.feedbackPanel.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
  }

  function submitAnswer() {
    if (state.recording) { stopVoice(true); showError("I stopped the recording. Check your transcript, then press “Score my answer” again."); return; }
    stopSpeaking();
    clearError();
    const text = els.answerInput.value.trim();
    const wc = getWords(text).length;
    if (!text) { showError("Give Alex something to score. Type your answer or use the microphone."); els.answerInput.focus(); return; }
    if (wc < 12) { showError("Give me a little more to work with — aim for at least 20 words (roughly 10–15 seconds of speech), then try again."); els.answerInput.focus(); return; }
    const q = currentQuestion();
    if (state.followupActive && state.followCtx) {
      const probe = state.followCtx.probe;
      const fu = evaluateFollowUp(text, probe, { mode: state.hasVoiceTiming ? "voice" : "typed", voiceSeconds: state.voiceSeconds });
      const primary = state.followCtx.primary;
      primary.followup = { probe: probe, result: fu };
      state.answers[state.qIndex] = primary;
      state.followupActive = false;
      state.followCtx = null;
      els.followupBox.classList.add("answered");
      els.answerPanel.classList.remove("followup-active");
      els.scoreBtn.disabled = true;
      els.scoreBtn.innerHTML = "Follow-up scored ✓";
      els.micBtn.disabled = true;
      renderFeedback(primary);
      return;
    }
    const previous = state.answers[state.qIndex];
    const result = evaluateAnswer(text, q, { mode: state.hasVoiceTiming ? "voice" : "typed", voiceSeconds: state.voiceSeconds });
    result.previousTotal = previous ? previous.total : null;
    result.delta = previous ? result.total - previous.total : null;
    state.answers[state.qIndex] = result;
    state.followCtx = { primary: result, probe: chooseFollowUp(result) };
    renderFeedback(result);
  }

  function useSampleAnswer() {
    if (state.recording) stopVoice(false);
    stopSpeaking(); clearError();
    state.hasVoiceTiming = false; state.voiceSeconds = 0; state.answerMode = "typed";
    resetVoiceUI();
    populateMicSupport();
    els.answerInput.value = currentQuestion().sample;
    updateCount();
    els.interviewerState.textContent = "Sample answer loaded. Score it, or edit it to make the story yours.";
  }

  function nextQuestion() {
    stopAllMedia();
    if (state.qIndex >= state.questions.length - 1) { renderSummary(); return; }
    state.qIndex += 1;
    loadQuestion(true);
  }

  // ---------- final report ----------
  function averageDimension(results, key) {
    if (!results.length) return 0;
    return Math.round(results.reduce((sum, r) => sum + r.dimensions[key].score, 0) / results.length * 10) / 10;
  }
  function overallBand(avg) {
    if (avg >= 82) return { label: "Interview-strong foundation", color: "#25d6b2" };
    if (avg >= 68) return { label: "Solid foundation, sharper stories next", color: "#6ec9ff" };
    if (avg >= 52) return { label: "Promising raw material, structure first", color: "#ffbd59" };
    return { label: "Early practice — keep the reps going", color: "#ff9c8d" };
  }
  const DIM_COLORS = { structure: "#25d6b2", relevance: "#ffbd59", clarity: "#6ec9ff", delivery: "#ff9c8d" };
  const DIM_NAMES = { structure: "Structure & storytelling", relevance: "Relevance & evidence", clarity: "Clarity & concision", delivery: "Delivery & expression" };

  function renderSummary() {
    stopAllMedia();
    const results = state.questions.map((_, i) => state.answers[i]).filter(Boolean);
    if (!results.length) { exitSession(); return; }
    const avg = Math.round(results.reduce((s, r) => s + r.total, 0) / results.length);
    const band = overallBand(avg);
    const avgs = { structure: averageDimension(results, "structure"), relevance: averageDimension(results, "relevance"), clarity: averageDimension(results, "clarity"), delivery: averageDimension(results, "delivery") };
    const weakest = Object.keys(avgs).sort((a, b) => avgs[a] - avgs[b])[0];
    const advice = {
      structure: "Your stories have substance, but the STAR shape is the main thing to tighten. Next rep: write the result first, then earn it with one sentence of context and two concrete actions.",
      relevance: "You tell a readable story; now make it unmistakably relevant to the role. Name the tools, decisions and outcomes this interviewer is listening for, and quantify the result.",
      clarity: "Your substance is there. Tighten the edit: fewer filler words, shorter sentences and one clear point per answer. Aim for 60–150 words for most behavioural questions.",
      delivery: "The content has promise; the next gain is delivery. Re-record the same answers aloud and aim for a steady, conversational pace with silent pauses instead of filler words."
    }[weakest];
    const totalWords = results.reduce((s, r) => s + r.metrics.wordCount, 0);
    const totalFillers = results.reduce((s, r) => s + r.metrics.fillerCount, 0);
    const quantified = results.filter((r) => r.metrics.star.result && r.metrics.numbers.length > 0).length;
    const voiceCount = results.filter((r) => r.mode === "voice").length;
    const dateStr = new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
    const dimsHtml = ["structure", "relevance", "clarity", "delivery"].map((k) => {
      const val = avgs[k]; // out of 25 already
      return '<div class="report-dim"><div class="metric-top"><span>' + DIM_NAMES[k] + '</span><strong>' + val + ' / 25</strong></div><div class="metric-bar"><i style="width:' + Math.round(val / 25 * 100) + '%;--bar-color:' + DIM_COLORS[k] + '"></i></div></div>';
    }).join("");
    const answerHtml = results.map((r, i) => {
      const topWin = r.strengths[0] || "";
      const topGrow = r.improvements[0] || "";
      return '<article class="report-answer"><div class="ra-num">' + String(i + 1).padStart(2, "0") + '</div><div class="ra-main"><h4>' + escapeHtml(r.prompt) + '</h4><p><b>Worked:</b> ' + escapeHtml(topWin) + '</p><p class="ra-grow"><b>Next:</b> ' + escapeHtml(topGrow) + '</p></div><div class="ra-score" style="--score-color:' + r.band.color + '"><strong>' + r.total + '</strong><small>out of 100</small></div></article>';
    }).join("");
    els.summaryView.innerHTML =
      '<div class="eyebrow light"><span class="live-dot"></span> Practice report · ' + escapeHtml(dateStr) + '</div>' +
      '<div class="report-top"><div class="report-ring" style="--score-color:' + band.color + '"><strong>' + avg + '</strong><small>Overall / 100</small></div><div class="report-copy"><div class="sc-label">' + escapeHtml(ROLE_META[state.roleKey].label) + ' · ' + escapeHtml(roundLabels[state.roundKey]) + ' · ' + results.length + ' answers</div><h3 id="summaryTitle">' + escapeHtml(band.label) + '</h3><p>' + escapeHtml(advice) + '</p><div class="report-stats"><div class="report-stat"><span>Answers scored</span><strong>' + results.length + '</strong></div><div class="report-stat"><span>Total words</span><strong>' + totalWords + '</strong></div><div class="report-stat"><span>Quantified results</span><strong>' + quantified + ' / ' + results.length + '</strong></div><div class="report-stat"><span>Filler words</span><strong>' + totalFillers + '</strong></div><div class="report-stat"><span>Voice answers</span><strong>' + voiceCount + ' / ' + results.length + '</strong></div></div></div></div>' +
      '<div class="report-dims">' + dimsHtml + '</div>' +
      '<h4 class="report-section-title">Question-by-question snapshot</h4><div class="report-answers">' + answerHtml + '</div>' +
      '<div class="report-caveat"><strong>Read this honestly:</strong> MockFluent prototype scores come from transparent text heuristics over your answers. They are coaching estimates for practice only — not an official IELTS/CEFR result, not a recruiter decision and not a prediction that you will be hired. Delivery is pace/filler based only when measured by microphone; it does not analyse pronunciation at the phoneme level yet. Nothing in this report was uploaded to a MockFluent server.</div>' +
      '<div class="report-actions"><button class="btn btn-bright" type="button" id="downloadReport">Download my practice report ↓</button><button class="btn btn-text-light" type="button" id="retakeInterview">Start a new interview</button></div>';
    showOnly(els.summaryView);
    els.appShell.scrollIntoView({ behavior: "smooth", block: "start" });
    $("downloadReport").addEventListener("click", () => downloadReport(results, avg, band, avgs));
    $("retakeInterview").addEventListener("click", () => { stopAllMedia(); showOnly(els.setupView); updateSetupPreview(); });
  }

  function downloadReport(results, avg, band, avgs) {
    const report = {
      schema: "mockfluent.practice-report.prototype.v1",
      product: "MockFluent working prototype",
      generatedAt: new Date().toISOString(),
      candidate: null,
      interview: { role: ROLE_META[state.roleKey].label, round: roundLabels[state.roundKey], questionCount: results.length },
      overall: { score: avg, outOf: 100, label: band.label },
      dimensionAveragesOutOf25: avgs,
      answers: results.map((r, i) => Object.assign({ number: i + 1 }, r)),
      disclaimer: "Rule-based practice estimates only. Not an official exam band, recruiter decision or hiring prediction. Typed answers use a text-based delivery estimate; voice pace is approximate."
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "mockfluent-" + state.roleKey + "-" + state.roundKey + "-practice-report.json";
    document.body.appendChild(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    const btn = $("downloadReport");
    if (btn) { btn.textContent = "Report downloaded ✓"; window.setTimeout(() => { const b2 = $("downloadReport"); if (b2) b2.textContent = "Download my practice report ↓"; }, 1800); }
  }

  // ---------- wire up ----------
  els.startBtn.addEventListener("click", startInterview);
  document.querySelectorAll('input[name="role"]').forEach((r) => r.addEventListener("change", updateSetupPreview));
  els.answerInput.addEventListener("input", () => {
    updateCount();
    if (!els.answerError.classList.contains("show") === false) clearError();
    if (!state.recording && !state.hasVoiceTiming) state.answerMode = "typed";
  });
  els.micBtn.addEventListener("click", toggleMic);
  els.replayBtn.addEventListener("click", speakQuestion);
  els.scoreBtn.addEventListener("click", submitAnswer);
  els.sampleBtn.addEventListener("click", useSampleAnswer);
  els.retryBtn.addEventListener("click", resetAnswerForRetry);
  els.nextBtn.addEventListener("click", nextQuestion);
  els.followBtn.addEventListener("click", startFollowUp);
  els.exitBtn.addEventListener("click", exitSession);

  // Warm up voice list if the browser loads it asynchronously.
  if (synth && typeof synth.addEventListener === "function") synth.addEventListener("voiceschanged", () => { /* voices are picked fresh on each utterance */ });
  updateSetupPreview();
  resetFeedbackPlaceholder();
  populateMicSupport();
  updateCount();

  // Exposed for automated checks of pure logic; no network involved.
  window.MockFluentPrototype = { evaluateAnswer, evaluateFollowUp, chooseFollowUp, buildVietnameseCoach, keywordPresent, keywordVariants, getWords, state, hasTTS, hasSTT, buildQuestions };
})();
