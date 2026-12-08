// Renders the live demo from the event stream of scripts/demo-ui.mts.
const $ = (s, el = document) => el.querySelector(s);
const cases = {};
const short = (s) => (s && s.length > 16 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s || "");
const ccd = (micro) => (Number(micro) / 1e6).toLocaleString("en", { maximumFractionDigits: 2 });
const txOf = (link) => (link && link.includes("/transaction/") ? link.split("/transaction/")[1] : null);
let started = 0;

setInterval(() => {
  if (!started) return;
  const s = Math.floor((Date.now() - started) / 1000);
  $("#clock").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}, 250);

function tx(what, who, hash) {
  if (!hash) return;
  const row = document.createElement("div");
  row.className = "tx";
  row.innerHTML = `<span class="what"></span><span class="who"></span><code></code><span>ccdexplorer.io/testnet</span>`;
  row.querySelector(".what").textContent = what;
  row.querySelector(".who").textContent = who;
  row.querySelector("code").textContent = `${hash.slice(0, 16)}…`;
  $("#ticker").prepend(row);
}

/** Text with bold parts, built from nodes (no innerHTML). */
function rich(el, parts) {
  el.replaceChildren(...parts.map((p) => (typeof p === "string" ? document.createTextNode(p) : Object.assign(document.createElement(p[0]), { textContent: p[1] }))));
}

function step(c, name, state, text) {
  const li = $(`[data-step="${name}"]`, c.el);
  li.className = state;
  if (text != null) $("span", li).textContent = text;
}

function makeCase(e) {
  const el = $("#case-tpl").content.firstElementChild.cloneNode(true);
  $(".avatar", el).textContent = e.label[0];
  $(".name", el).textContent = e.label;
  $(".human", el).textContent = `Human: ${e.human}`;
  $(".agent-meta", el).textContent = `agent #${e.tokenId}  ·  pays from ${short(e.wallet)}`;
  $("#cases").append(el);
  return { el, id: e.caseId, label: e.label };
}

const checkText = {
  registry: (c) => (c.ok ? "Active, owner and pay wallet on record" : c.detail),
  badge: (c) => (c.ok ? "Concordium check_badge: valid, card hash = on-chain hash" : c.detail),
  adult: (c) => (c.ok ? "Proof verified, audit record anchored. Nothing else revealed." : "Proof rejected: the human is not 18+"),
  bonuz: (c) => c.detail.replace(/^bonuz birth certificate /, ""),
};

function onEvent(e) {
  const c = e.caseId && cases[e.caseId];
  switch (e.type) {
    case "ready":
      $("#sponsor-addr").textContent = `sponsor ${e.sponsor}`;
      $("#status").textContent = "Concordium testnet, live";
      return;
    case "case_start": {
      if (!started) started = Date.now();
      const nc = (cases[e.caseId] = makeCase(e));
      nc.el.classList.remove("waiting");
      nc.el.classList.add("active");
      step(nc, "registry", "run", "reading CIS-8004 agent_of");
      return;
    }
    case "check": {
      const k = e.check;
      if (k.name === "bonuz" && /SKIPPED/.test(k.detail)) step(c, "bonuz", "warn", "skipped in this dev run");
      else step(c, k.name, k.ok ? "pass" : "fail", (checkText[k.name] || ((x) => x.detail))(k));
      const next = { registry: "badge", badge: "adult", adult: "bonuz", bonuz: "payer" }[k.name];
      if (k.ok && next) step(c, next, "run", next === "adult" ? "venue anchors an 18+ request on chain" : next === "payer" ? "booking: the venue answers 402" : next === "bonuz" ? "verify_ai on mcp.bonuz.market + CIS-8 binding" : "checking");
      if (k.name === "adult" && k.ok) tx("18+ audit record anchored", c.label.split(",")[0], txOf(k.link));
      return;
    }
    case "proof_requested":
      step(c, "adult", "run", "request anchored. Asking the human to prove 18+");
      tx("18+ verification request anchored", c.label.split(",")[0], e.tx);
      return;
    case "buyer_step":
      if (e.step === "human_proved") step(c, "adult", "run", e.ok ? "human built a zero-knowledge proof: age >= 18" : "the human cannot prove 18+");
      if (e.step === "payment_requested") step(c, "payer", "run", `402: pay ${ccd(e.data.amount)} CCD. Fee sponsor: bonuz. Agent signs.`);
      return;
    case "payer_check":
      step(c, "payer", e.ok ? "pass" : "fail", e.ok ? `paid from its registered wallet ${short(e.sender)}` : `payer ${short(e.sender)} is not the agent's wallet. Blocked before settlement.`);
      if (e.ok) step(c, "settled", "run", "bonuz adds the sponsor signature, submits");
      return;
    case "settled":
      step(c, "settled", "pass", `finalized ${short(e.tx)}`);
      tx("x402 payment settled, 2 CCD", c.label.split(",")[0], e.tx);
      return;
    case "tx_detail":
      rich($(".receipt", c.el), [
        ["b", "On chain: "], `${short(e.sender)} sent `, ["b", `${ccd(e.amount)} CCD`], " to the venue. Fee paid by the agent: ",
        ["b", `${ccd(e.senderFee)} CCD`], ". Fee paid by bonuz: ", ["b", `${ccd(e.sponsorFee)} CCD`], ".",
      ]);
      $(".receipt", c.el).classList.add("show");
      return;
    case "case_end":
      c.el.classList.remove("active");
      c.el.classList.add("done", e.booked ? "ok" : "no");
      $(".stamp", c.el).textContent = e.booked ? "BOOKED + PAID" : "REFUSED";
      c.el.querySelectorAll(".steps li").forEach((li) => {
        if (!/pass|fail|warn/.test(li.className)) {
          li.className = "skip";
          $("span", li).textContent = li.dataset.step === "payer" ? "no payment was requested" : li.dataset.step === "settled" ? "nothing settled, no CCD moved" : "not reached";
        }
      });
      return;
    case "done":
      $("#status").textContent = "Concordium testnet, run complete";
      window.__done = true;
      return;
  }
}

const es = new EventSource("/events");
es.onmessage = (m) => onEvent(JSON.parse(m.data));
window.__ready = true;
