"use strict";
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const num = (v, d = 3) => v === null || v === undefined ? "–" : String(Number(Number(v).toPrecision(d)));
const words = s => { const t = String(s ?? "").replace(/_/g, " "); return t.charAt(0).toUpperCase() + t.slice(1); };
const COLORS = ["#479cea", "#e8b422", "#e07a5f"];

// ---------------------------------------------------------------- pipeline
const samplingView = document.documentElement.dataset.objective === "4";
// Objective 4 lives in its own folder and reads the data of objective3/.
const DATA = (document.documentElement.dataset.shared || "") + "data/";
const steps = samplingView ? [
  ["Select a source", "Choose the population to sample", "Select a logical scenario and a data source. The source determines whether the encounter comes from a fitted distribution or a recorded case.", "logical"],
  ["Sample values", "Pair an encounter with an environment", "Explore how Sobol points select values from the distributions. For recorded encounters, only the environment is sampled. Choose a dot to see the resulting values.", "sampling"],
  ["Check and replay", "Test the planned collision", "Check whether the vehicle model can follow the path on the selected surface. Inspect rejected draws, then replay a valid case and download its files.", "check"]
] : [
  ["Choose a scenario", "Choose a logical scenario and its map", "Each logical scenario describes how certain road users behave before a crash. It has one standard map, written in OpenDRIVE. Scenarios of the same type share the map.", "logical"],
  ["Describe values", "Describe the parameters by distributions", "Speeds, gaps and body sizes come from driving data or recorded crashes. Weather, road surface and sun position come from police crash records. Values that occur together are kept together in a joint distribution. All other values are calculated from these.", "parameters"],
  ["Write the template", "Write the logical scenario to OpenSCENARIO", "A template declares the parameters and describes how the road users act. The distributions are written next to it, as complete sets of values.", "openscenario"],
];
function buttons(id, names, selected, change) {
  $(id).replaceChildren(...names.map((name, i) => {
    const b = document.createElement("button");
    b.innerHTML = name;
    b.setAttribute("aria-pressed", i === selected);
    b.onclick = () => {
      for (const item of $(id).children) item.setAttribute("aria-pressed", item === b);
      change(i);
    };
    return b;
  }));
}
buttons("steps", steps.map(([title], i) => `<b>${i + 1}</b>${title}`), 0, i => {
  $("explain").innerHTML = `<h3>${steps[i][1]}</h3><p>${steps[i][2]}</p><a href="#${steps[i][3]}">Go to this step ↓</a>`;
});
$("steps").firstChild.click();

// ---------------------------------------------------------------- state and loading
let index, logical, group, map, stats, axes, environment, scene, row, tab = 0, setTab = 0, frame, last, view, follow = false, request = 0;
const cache = new Map();
function load(path, type = "json") {
  if (!cache.has(path)) cache.set(path, fetch(DATA + path).then(r => {
    if (!r.ok) throw Error(`${r.status} ${path}`);
    return r[type]();
  }).catch(e => { cache.delete(path); throw e; }));
  return cache.get(path);
}
const keyOf = id => id.replaceAll("+", "-");
const caseDir = () => `cases/${keyOf(logical.logical_id)}/${group.key}/`;
function options(id, list, value) {      // list: [[value, text], ...]
  $(id).replaceChildren(...list.map(([v, text]) => new Option(text, v)));
  if (list.some(([v]) => v === value)) $(id).value = value;
}
const behaviour = b => b.split("+").map(p => {
  const [type, action] = p.split(":");
  return words(type) + (action === "unknown" ? ", action unknown" : action ? " " + action.replace(/_/g, " ") : "");
}).join(" / ");
const setNames = {ciss_crash_cases: "CISS crash cases", "100car_crash_cases": "100-Car crash cases", inD_counterfactual_min_ttc: "inD encounters",
  uniD_counterfactual_min_ttc: "uniD encounters", kit_counterfactual_min_ttc: "KITScenes encounters", preper_counterfactual_min_ttc: "PREPER test runs",
  inD_lowest_5pct_min_ttc: "inD, lowest 5% TTC", drift_alongside: "highD lane drift", encroachment_alongside: "highD lane change"};
function setName(s) {
  const t = s.match(/^(?:(front|rear)_first__)?TTC_lt_(\d+)p(\d+)$/);
  return t ? `${t[1] ? words(t[1]) + " pair first, " : ""}TTC below ${t[2]}.${t[3]} s` : setNames[s] || words(s);
}
const evidence = {empirical: "Measured values", model_inferred: "Inferred from a fitted model", extrapolated: "Extrapolated by a fitted model",
  empirical_counterfactual: "Measured encounters without a crash", empirical_crash_case: "Recorded crash cases",
  staged_test_track_counterfactual: "Staged test-track runs"};
const replayed = () => group.sampling.kind === "cases";
const groupName = s => setName(s.source_set) + (s.selection ? `, ${s.selection}` : "") + (s.sampling.kind === "cases" ? " · recorded cases" : "");
const column = name => group.columns.find(c => c.name === name);
const title = c => `${c.label} (${c.unit})`;

// The address keeps the selection, so that links and the browser's back button work.
function remember(push) {
  const q = new URLSearchParams({logical: logical.logical_id});
  if (group) q.set("set", group.set_id);
  if (row) q.set("case", row.id);
  // Objectives 3 and 4 share the scenario address; the links switch folder and keep the selection.
  for (const link of document.querySelectorAll("[data-view]")) {
    link.href = new URL(`../objective${link.dataset.view}/?${q}`, location.href);
  }
  const url = `?${q}${location.hash}`;
  if (url !== location.search + location.hash) history[push ? "pushState" : "replaceState"](null, "", url);
}

// ---------------------------------------------------------------- selectors
function matching() {
  const terms = $("search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const label = Object.fromEntries(index.functional.map(f => [f.id, f.label]));
  return index.logical.filter(l => {
    const text = `${l.id} ${l.behaviour} ${label[l.functional]}`.replace(/_/g, " ").toLowerCase();
    return terms.every(t => text.includes(t));
  });
}
const status = l => l.instances ? (l.sampled ? "" : " · recorded cases") : l.sets ? " · no replay" : " · no data";
function fillFamilies(wanted) {
  const list = matching(), ids = new Set(list.map(l => l.functional));
  const filled = new Set(list.filter(l => l.sets).map(l => l.functional));
  const families = index.functional.filter(f => ids.has(f.id)).sort((a, b) => filled.has(b.id) - filled.has(a.id));
  options("family", families.map(f => [f.id, f.label + (filled.has(f.id) ? "" : " · no data")]), wanted);
  return list;
}
function fillVariants(wanted) {
  const list = matching().filter(l => l.functional === $("family").value).sort((a, b) => (b.instances > 0) - (a.instances > 0));
  options("variant", list.map(l => [l.id, behaviour(l.behaviour) + status(l)]), wanted);
}
async function select(id, setId, caseId, push = true) {
  const ticket = ++request;
  stop();
  const item = index.logical.find(l => l.id === id);
  fillFamilies(item.functional);
  fillVariants(id);
  if (!item.sets) {
    logical = {logical_id: id};
    group = row = scene = null;
    for (const e of document.querySelectorAll(".withdata")) e.hidden = true;
    $("instance").hidden = true;
    $("group").disabled = true;
    options("group", [["", "None"]]);
    $("heroName").textContent = "No replay for this selection";
    $("heroRoad").innerHTML = $("heroValues").textContent = "";
    $("description").textContent = `${item.records.toLocaleString("en")} crash record${item.records === 1 ? " shows" : "s show"} this behaviour. Its parameters are not filled yet because ${item.status === "other_archetype" ? "no motion model covers it" : "no suitable driving data is available"}.`;
    return remember(push);
  }
  const page = await load(`logical/${item.key}.json`), weather = await load(`environment/${page.environment_file}`);
  if (ticket !== request) return;
  logical = page;
  environment = weather;
  for (const e of document.querySelectorAll(".withdata")) e.hidden = false;
  $("group").disabled = false;
  const first = logical.sets.find(s => s.cases.length) || logical.sets[0];
  options("group", logical.sets.map(s => [s.set_id, groupName(s)]), logical.sets.some(s => s.set_id === setId) ? setId : first.set_id);
  await selectGroup(caseId, push, ticket);
}
async function selectGroup(caseId, push = true, ticket = ++request) {
  stop();
  group = logical.sets.find(s => s.set_id === $("group").value);
  row = scene = null;
  const ground = await load(`maps/${group.map}.json`);
  if (ticket !== request) return;
  map = ground;
  if (!samplingView) showMap();
  axes = firstAxes();
  options("x", group.drawn_columns.map(n => [n, title(column(n))]), axes[0]);
  options("y", group.drawn_columns.map(n => [n, title(column(n))]), axes[1]);
  const parts = [`${evidence[group.evidence] || words(group.evidence)}.`];
  if (group.selection) parts.push(`${words(group.selection)} the other.`);
  if (group.layout_text) parts.push(group.layout_text);
  if (logical.behaviour.includes("turning_")) parts.push("The crash records come mostly from the UK, which drives on the left. The replay drives on the right, so left and right turns are swapped.");
  if (logical.borrowed_from_logical_id) parts.push("These samples are borrowed from a sibling behaviour. Do not count them twice.");
  $("description").textContent = parts.join(" ");
  $("instance").hidden = !group.cases.length;
  if (!samplingView) {
    parameters();
    encounterMethod();
  }
  showEnvironment();
  if (samplingView) {
    sampling();
    showChecks();
    $("toReplay").hidden = !group.cases.length;
  }
  $("count").textContent = !group.cases.length ? "No runnable scenario" : `${group.sampling.valid} valid scenarios. The first ${group.cases.length} can be replayed.`;
  options("row", group.cases.map(c => [c.id, `Scenario ${c.id} · ${conditions(c.environment)}`]));
  $("row").parentElement.hidden = !group.cases.length;
  if (!await loadStats(ticket)) return;
  if (samplingView) {
    $("axes").hidden = group.drawn_columns.length < 2;
    if (group.cases.length) return choose(Math.max(0, group.cases.findIndex(c => c.id === caseId)), push, ticket);
  } else {
    matrix();
    $("openscenario").hidden = !group.cases.length;
  }
  if (group.cases.length) {
    downloads("logicalLinks", {"Template and value sets (ZIP)": "logical.zip"});
    $("logicalLinks").insertAdjacentHTML("beforeend", `<a class="download" href="${DATA}environment/${logical.environment_file}" download="environment_${logical.environment_file}">Environment distribution (JSON) ↓</a>`);
    const [first, full] = await Promise.all([load(`${caseDir()}${group.cases[0].id}.json`), load("example/example.json")]);
    if (ticket !== request) return;
    openScenario(first, full);
    row = group.cases.find(c => c.id === caseId);
  } else if (samplingView) {
    $("heroName").textContent = "No replay for this selection";
    $("heroRoad").innerHTML = $("heroValues").textContent = "";
    values();
  }
  plot();
  remember(push);
}

// ---------------------------------------------------------------- parameters and who they belong to
const INK = {A: "#1f6fb8", B: "#8a6400", C: "#b4492f", Environment: "#2e7d57", Encounter: "#5a636b", Road: "#4b4f78"};
const FILL = {A: "#e3effb", B: "#fbf1d3", C: "#fae5de", Environment: "#e0f1e8", Encounter: "#eceef0", Road: "#e7e7f3"};
const chip = o => `<span class="chip" style="background:${INK[o]}">${o}</span>`;
const order = o => Object.keys(INK).indexOf(o) + (o === "Environment" ? 9 : 0);
const span = r => r[0] === r[1] ? num(r[0]) : `${num(r[0])} to ${num(r[1])}`;
const some = v => v.length > 3 ? `${v.slice(0, 3).join("; ")} and ${v.length - 3} more` : v.join("; ");
const badge = kind => `<span class="badge ${kind.split(" ")[0].toLowerCase()}">${kind}</span>`;
function definedBy(c) {
  if (c.dependency === "derived") return badge("Range");
  if (c.min === c.max) return badge("Fixed value");
  if (c.dependency === "fixed") return badge("Range");
  if (c.dependency === "independent") return badge("Independent distribution");
  return badge("Joint distribution");
}
function parameters() {
  const people = logical.participants.map(p => p.participant_id), type = p => words(logical.participants.find(q => q.participant_id === p).type);
  const used = new Set(group.columns.map(c => c.owner));
  $("legend").innerHTML = [...people.map(p => [p, type(p)]), ["Encounter", "the road users together"], ["Road", "lanes and obstacles"], ["Environment", "weather, road surface and light"]]
    .filter(([o]) => used.has(o) || o === "Environment").map(([o, t]) => `<span>${chip(o)} ${esc(t)}</span>`).join("");
  const row = (o, cells) => `<tr style="background:${FILL[o]}"><td>${chip(o)}</td>${cells.map((c, i) => `<td${i === 1 ? ' class="num" data-label="Range"' : cells.length > 3 && i === 2 ? ' data-label="Calculated from"' : ""}>${c}</td>`).join("")}</tr>`;
  const list = calculated => group.columns.filter(c => (c.dependency === "derived") === calculated).sort((a, b) => order(a.owner) - order(b.owner));
  const cells = c => [esc(title(c)), c.template[0] ? span(c.template[0]) : span([c.min, c.max])];
  const joint = badge("Joint distribution");
  $("given").innerHTML = list(false).map(c => row(c.owner, [...cells(c), definedBy(c)])).join("")
    + [["Weather", "5 conditions"], ["Road surface", "3 conditions"], ["Sun elevation (°)", "−90 to 90"], ["Sun azimuth (°)", "0 to 360"]].map(([n, r]) => row("Environment", [n, r, joint])).join("");
  $("calculated").innerHTML = list(true).map(c => row(c.owner, [...cells(c), `<span title="${esc(c.from.join("; "))}">${esc(some(c.from)) || "–"}</span>`, definedBy(c)])).join("")
    + [["Illuminance (lx)", "0 to 100,000", "Sun elevation; weather"], ["Cloud state", "4 states", "Weather"], ["Visual range (m)", "200 to 100,000", "Weather"], ["Precipitation (mm/h)", "0 to 5", "Weather"]]
      .map(([n, r, f]) => row("Environment", [n, r, f, badge("Range")])).join("");
}

// ---------------------------------------------------------------- how the encounter distribution is obtained
const table = (id, rows) => { $(id).innerHTML = rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join(""); };
function encounterMethod() {
  const kind = group.sampling.kind, type = group.archetype, n = group.sampling.source_rows;
  const data = /^(inD|uniD|kit|preper|ciss|100car)_/.exec(group.source_set)?.[1];
  const rows = [], crash = data === "ciss" || data === "100car", plural = n === 1 ? "" : "s";
  if (kind === "evt") {
    $("encounterLead").textContent = "Dangerous moments are rare, even in a large data set. An extreme-value model describes them, and completes them with ordinary driving at the same speed.";
    rows.push(["Data", "highD: vehicle tracks recorded by drone on German motorways."],
      ["Critical moment", "The model describes the time to collision, the speed of the vehicle ahead and the speed difference together. A generalised Pareto distribution gives the short times to collision, and the recorded distributions give the speeds. A t copula links the three."],
      type === "three_vehicle_chain" ? ["Third vehicle", "One recorded group of three vehicles at a similar speed gives the gap and the speed difference to the third vehicle, and all body sizes."]
        : logical.behaviour.includes("slowing") ? ["Braking", "One recorded braking of a vehicle ahead, at a similar speed, gives the deceleration and the speed difference at its start."]
          : ["Headway", "The time headway at the start comes from recorded approaches at that speed."]);
    if (type !== "three_vehicle_chain") rows.push(["Body sizes", "Drawn from all recorded vehicles of the same type, independently of the speeds."]);
    else rows.push(["Headway", "The time headway of the first pair at the start comes from recorded approaches at that speed."]);
    rows.push(["Samples", `${count(n)} combinations were drawn from this model and form a possible scenario.`]);
  } else if (kind === "conditional") {
    const side = type !== "junction_following";
    $("encounterLead").textContent = side ? "Side-by-side driving and sideways movements are common in the data, but rarely occur together. Both are recorded, and are combined here at a similar speed."
      : "The most critical recorded moments are combined with recorded driving at a similar speed.";
    rows.push(["Data", side ? "highD: vehicle tracks recorded by drone on German motorways." : "inD: tracks recorded by drone at German junctions."],
      side ? ["Recorded state", "One moment with two cars side by side gives both speeds, the gaps, the lane widths and the body sizes."]
        : ["Critical moment", "The 5% of car-following episodes with the lowest time to collision. One episode gives the time to collision, both speeds and the body sizes."],
      side ? ["Sideways movement", `One recorded ${type === "sideswipe" ? "lane change" : "drift within a lane"} at a similar speed gives the sideways speed.`]
        : logical.behaviour.includes("slowing") ? ["Braking", "One recorded braking at a similar speed gives the deceleration and the speed difference at its start."]
          : ["Headway", "The time headway at the start comes from recorded approaches at that speed."],
      ["Samples", `${count(n)} combinations form a possible scenario.`]);
  } else {
    $("encounterLead").textContent = `No curve is fitted here. The recorded cases themselves are the joint distribution: all values of one ${crash ? "crash" : "encounter"} stay together.`;
    rows.push(["Data", {ciss: "CISS: investigated crashes in the US, with the speeds stored by the vehicles.", "100car": "100-Car: crashes recorded in instrumented cars in the US.", inD: "inD: tracks recorded by drone at German junctions.",
      uniD: "uniD: tracks recorded by drone on a German university campus.", kit: "KITScenes-LongTail: unusual situations recorded from a moving car.", preper: "PREPER: staged runs on a test track."}[data]]);
    if (!crash) rows.push(["From encounter to collision", "No crash happened in these encounters. From one recorded moment, both road users are assumed to go on at their speed without reacting, which would lead to a collision."]);
    rows.push(["Samples", `${count(n)} recorded ${crash ? "crash" + (n === 1 ? "" : "es") : "encounter" + plural}.`]);
  }
  rows.push(["Meaning", "The distribution shows which values occur together in this data source. It does not say how often such crashes happen on the road."]);
  table("encounterMethod", rows);
}
function firstAxes() {                   // the speeds of two road users, if there are any
  const names = group.drawn_columns, speed = names.filter(n => column(n).unit === "m/s" && /^[ABC]$/.test(column(n).owner));
  const a = speed[0] ?? names[0], b = speed.find(n => column(n).owner !== column(a).owner) ?? names.find(n => n !== a);
  return [a, b];
}
const MIN_CORRELATION = 10;              // cases below which a correlation says nothing
function matrix() {
  const names = group.drawn_columns;
  $("encounterCharts").hidden = $("axes").hidden = names.length < 2;
  if (names.length < 2) return void ($("matrix").innerHTML = "");
  const short = c => `<th title="${esc(title(c))}">${chip(c.owner)} ${esc(c.label)}</th>`;
  $("matrix").innerHTML = `<tr><td></td>${names.slice(0, -1).map((n, c) => `<th title="${esc(column(n).label)}">${c + 1}</th>`).join("")}</tr>`
    + names.map((y, r) => `<tr><th class="nr">${r + 1}</th>${short(column(y)).replace("<th", '<th class="name"')}${names.slice(0, -1).map((x, c) => {
      if (c >= r) return "<td></td>";
      const p = pair(stats.source, x, y), q = p && p.n >= MIN_CORRELATION && p.spearman !== null ? p.spearman : null;
      const color = q === null ? "#eceef0" : `${q < 0 ? "rgba(224,122,95," : "rgba(59,130,196,"}${(.06 + .8 * Math.abs(q)).toFixed(2)})`;
      return `<td>${p ? `<button data-x="${x}" data-y="${y}" style="background:${color}" aria-label="${esc(column(x).label)} and ${esc(column(y).label)}">${q === null ? "·" : (Math.round(q * 100) / 100 || 0).toFixed(2)}</button>` : ""}</td>`;
    }).join("")}</tr>`).join("");
  $("matrix").rows[0].insertCell(0);
}
$("matrix").onclick = e => { const b = e.target.closest("button"); if (b) setAxes(b.dataset.x, b.dataset.y); };
function setAxes(x, y) {
  axes = [x, y];
  $("x").value = x;
  $("y").value = y;
  plot();
}

// ---------------------------------------------------------------- distributions in OpenSCENARIO
const escXml = t => esc(t).replace(/&quot;/g, '"');
const paint = xml => xml.split("\n").map(l => {        // colour the lines that name a parameter
  const o = /["$]([ABC])_/.exec(l)?.[1] ?? (/Env_/.test(l) ? "E" : "");
  return o ? `<span class="p${o}">${escXml(l)}</span>` : escXml(l);
}).join("\n");
const rounded = v => isNaN(v) || String(v).length < 8 ? v : String(Number(Number(v).toFixed(3)) || 0);
const valueSet = c => `<ScenarioFile filepath="template.xosc"/>\n<!-- … -->\n<ParameterValueSet>\n${c.assignments.map(([n, v]) => `  <ParameterAssignment parameterRef="${n}"\n      value="${rounded(v)}"/>`).join("\n")}\n</ParameterValueSet>`;
function openScenario(first, full) {
  const sets = index.environment.value_sets;
  table("mapping", [["Map", "template.xosc links to road.xodr."],
    ["Parameters", "Declared by name in template.xosc. The road users, their actions and the environment refer to these names."],
    ["Encounter distribution", `Value sets in distribution.xosc. Each holds the speeds, speed changes, body sizes and times of one drawn scenario, and its environment. The file here has the ${group.cases.length === 1 ? "one scenario" : `${group.cases.length} scenarios`} on this page.`],
    ["Environment distribution", `${sets} value sets in environment.xosc, all with the same weight. They keep the shares of the joint distribution. The template sets them with one EnvironmentAction.`],
    ["Calculated parameters", "Start positions, times and illuminance are calculated first and stored in the same sets."],
    ["Presets", "Cloud state, visual range and precipitation are fixed per weather. Version 1.1 has no field for a wet road, so the surface is a named property. The friction factor stays 1. Grip is considered when the paths and speeds are planned."],
    ["Not written", "The road users follow standard paths on the standard map. Recorded positions, distances and headings are therefore not in the files."]]);
  $("logicalLinks").insertAdjacentHTML("beforeend", `<small>The archive of one scenario has all its value sets: <a href="${DATA}example/example.zip" download="full_example.zip">car closing in on a slower car, ${full.value_sets} sets (ZIP)</a>.</small>`);
  const parts = [["template.xosc", group.excerpts.template], ["distribution.xosc", valueSet(first)],
    ["environment.xosc", group.excerpts.environment.replace(/" value=/g, '"\n      value=')]];
  buttons("setTabs", ["Template", "Encounter sets", "Environment sets"], setTab, i => {
    setTab = i;
    $("setName").textContent = parts[i][0];
    $("setXml").innerHTML = paint(parts[i][1]);
    $("setXml").scrollTop = 0;
  });
  $("setTabs").children[setTab].click();
}

// ---------------------------------------------------------------- sampling
const freeNames = {critical_ttc: "critical time to collision", critical_v_front: "speed of the vehicle in front", critical_v_rear_given_front: "speed of the vehicle behind",
  process: "headway or braking at that speed", length_follower: "length of the follower", length_leader: "length of the leader", start_time_headway: "headway at the start",
  highd_platoon: "a recorded platoon at that speed", ind_critical_state: "a recorded critical state", side_by_side_configuration: "a recorded side-by-side position",
  lane_change_lateral_speed: "the sideways speed of a recorded lane change", drift_episode: "a recorded drift", ind_encounter: "a recorded encounter", crash_case: "a recorded crash"};
function sampling() {
  const s = group.sampling, c = index.counts;
  $("drawLead").textContent = {evt: "A Sobol sequence spreads points evenly over the space of probabilities. The inverse of each distribution turns a point into values, so all parts of the joint distribution are covered.",
    conditional: "A Sobol sequence spreads points evenly. Each point picks one recorded state, and then a recorded movement at a similar speed.",
    cases: "A Sobol sequence puts the recorded cases in an even, random order. When all have been used, they are drawn again in a new order, each time with a new environment."}[s.kind];
  const rows = [["Each point gives", words(list(s.free.map(f => freeNames[f] || f.replace(/_/g, " ")))) + (s.kind === "cases" ? ", with all its values." : ". The other values follow from these.")],
    ["Valid scenarios", replayed() ? `${count(s.valid)}, from ${s.different === 1 ? "one recorded case" : `${count(s.different)} different recorded cases`} of ${count(s.source_rows)}.${s.different < s.valid ? " Repeated cases differ in their environment." : ""}` : `${count(s.valid)}. The distribution is known from ${count(s.source_rows)} possible combinations.`]];
  if (s.fit && s.different !== s.source_rows) rows.push(["Compared with the distribution", `Largest difference ${num(100 * s.fit.distance, 2)}% for a single value and ${num(s.fit.dependence, 2)} for a rank correlation. ${s.fit.p < .05 ? "The test finds a difference" : "No significant difference"} (p = ${num(s.fit.p, 2)}).${s.fit.p < .05 ? " The logical scenario tries up to 20 movements for each state, the draw only one. States that rarely fit are therefore drawn less often." : ""}`]);
  rows.push(["All logical scenarios", `${count(c.valid)} valid scenarios, ${count(s.valid)} for each of the ${c.sets} data sources. This page shows ${c.instances}, 8 per data source.`]);
  table("drawMethod", rows);
  $("replayNotice").hidden = !replayed();
  $("replayNotice").textContent = "Each scenario repeats the speeds, sizes and times of one recorded case. Only its combination with the environment is new.";
  table("envDraw", [["Three more Sobol values", "The first picks a combination of weather and road surface. The second gives the sun elevation in that condition, the third the azimuth at that elevation."],
    ["Link to the encounter", "The environments are matched with the encounters in random order. They are assumed to be independent, because the driving data cover too few conditions to show how drivers adapt." + (replayed() ? " The environment is therefore not that of the recorded case." : "")]]);
}
const reasons = {"more tyre grip needed than the road gives": "The turn, lane change or braking needs more grip than the road gives",
  "the vehicle model cannot follow the planned path": "The vehicle model leaves the planned path",
  "the driven vehicles miss each other": "The vehicle model misses the other road user",
  "they close in too slowly for their change of speed": "The road users close in too slowly",
  "the bodies do not close in on each other": "The road users do not close in on each other"};
const impossible = [["Outside observed driving", /start_ttc|start_thw|trigger_thw|brake_duration|speed_drop/], ["No possible motion leads to the critical moment", /^kinematically/],
  ["The vehicles are not side by side at contact", /^alongside/], ["No second impact, or too late", /^second_impact/], ["No recorded driving at that speed", /^highd/]];
function showChecks() {
  const s = group.sampling, c = index.counts, share = (n, of) => !n ? "0" : of ? `${count(n)} (${percent(n / of)})` : "–", G = index.friction;
  table("checkMethod", [
    ["1. Possible values", "The drawn values must form a possible encounter. For example, the headway must be one that drivers keep at that speed. Recorded cases always pass."],
    ["2. Tyre grip", "The path and speeds are planned for the road surface. The acceleration for braking and turning must stay below friction coefficient × 9.81 m/s², with a margin of 5%. The road users must also clearly close in on each other, or the contact has no definite time."],
    ["3. Vehicle model", `The CommonRoad single-track drift model has a body, steering, brakes and tyres. A controller steers it along the plan on the drawn surface. It must still hit the other road user, and stay within ${index.tolerance_m} m of the plan until then.`],
    ["Covered by the model", "Cars and vans that brake, turn or change lane. Trucks, motorcycles, bicycles and pedestrians move as planned, and so do cars going straight at constant speed."]]);
  const failed = r => Object.values(r).reduce((a, b) => a + b, 0), cell = v => `<td class="num">${v}</td>`;
  const rows = [["Drawn", count(s.drawn), count(c.drawn)], ["Valid", share(s.valid, s.drawn), share(c.valid, c.drawn)],
    ...Object.keys(index.rejected).map(k => [`Failed: ${(reasons[k] || k).charAt(0).toLowerCase()}${(reasons[k] || k).slice(1)}`, share(s.rejected[k] || 0, s.drawn), share(index.rejected[k], c.drawn)]),
    ...Object.keys(G).map(k => [`Valid on ${k === "dry" ? "a dry road" : k === "wet" ? "a wet road" : "ice or snow"}`, ...[s, index].map(q => q.by_surface[k][0] ? `${count(q.by_surface[k][1])} of ${count(q.by_surface[k][0])}` : "–")])];
  $("checkResult").innerHTML = rows.map(([k, ...v]) => `<tr><td>${esc(k)}</td>${v.map(cell).join("")}</tr>`).join("");
  const lost = failed(s.impossible), why = impossible.map(([t, m]) => [t, Object.entries(s.impossible).filter(([k]) => m.test(k) || k === "other_pair_start_thw_ok" && t.startsWith("Outside")).reduce((a, [, n]) => a + n, 0)]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
  $("checkNote").textContent = replayed() ? "Draws count from step 2 on. All draws here are recorded cases, so step 1 rejects none."
    : `Draws count from step 2 on. Before that, step 1 kept ${count(s.points - lost)} of ${count(s.points)} Sobol points. The others failed for these reasons: ${why.map(([t, n]) => `${t.charAt(0).toLowerCase()}${t.slice(1)} ${count(n)}`).join("; ")}.`;
  $("friction").innerHTML = [["Dry", G.dry, "UN R13-H: about 0.8. VTI: 0.8 to 1.0. Wong: 0.8 to 0.9."], ["Wet", G.wet, "EU 228/2011: 0.7 ± 0.1 on a wetted test track. VTI: 0.7 to 0.8. Wong: 0.5 to 0.7 on asphalt."],
    ["Ice or snow", G.icy_or_snow, "UN R13-H: 0.3 or less for a slippery surface. VTI: packed snow 0.20 to 0.30, black ice 0.15 to 0.30. Wong: snow 0.2, ice 0.1."]]
    .map(([a, v, t]) => `<tr><td>${a}</td><td class="num">${v}</td><td>${t}</td></tr>`).join("");
}
function showMap() {
  const m = map, plain = !m.arms, many = v => v.length > 1 ? `${v[0]} to ${v.at(-1)}` : v[0];
  $("mapTitle").textContent = `Standard map: ${m.title}`;
  $("mapText").textContent = m.text;
  const users = index.logical.filter(l => l.map === m.id).length;
  $("mapFacts").innerHTML = [["Layout", plain ? `Straight road, ${m.lengths_m[0]} m` : `Junction with ${m.arms} arms, ${m.lengths_m.at(-1)} to ${m.lengths_m[0]} m long`],
    ["Lanes", `${many(m.lanes_per_direction)} per direction, ${m.lane_width_m} m wide`],
    ["Equipment", [m.traffic_lights && `${m.traffic_lights} traffic lights`, m.crosswalks && "crosswalk and sidewalks", m.furniture.signals.some(s => s.kind === "give_way") && "give-way sign"].filter(Boolean).join(", ") || "None"],
    ["Used by", `${users} logical scenario${users === 1 ? "" : "s"}`]
  ].map(([k, v]) => `<tr><td>${k}</td><td>${esc(v)}</td></tr>`).join("");
  $("mapLinks").innerHTML = `<a class="download" href="${DATA}maps/${m.id}.xodr" download="${m.id}.xodr">OpenDRIVE map (.xodr) ↓</a>`;
  const ends = m.roads.flatMap(r => [roadPoint(r, 0, 0), roadPoint(r, r.length, 0)]);
  const views = [bounds([m.meeting], 660 / 400, 0, 130), bounds(ends, 660 / 400, 15, 130)];
  buttons("mapTabs", ["Meeting place", "Whole map"], 0, i => {
    $("map").setAttribute("viewBox", viewBox(views[i]));
    $("map").innerHTML = roadSvg() + `<circle cx="${m.meeting[0]}" cy="${-m.meeting[1]}" r="${views[i].w / 60}" fill="none" stroke="#e8b422" stroke-width="${views[i].w / 260}"/>`;
  });
  $("mapTabs").firstChild.click();
}

// ---------------------------------------------------------------- environment
const weatherNames = {clear: "Clear", wind_other: "Wind or other", fog: "Fog", rain: "Rain", snow_hail: "Snow or hail"};
const surfaceNames = {dry: "dry road", wet: "wet road", icy_or_snow: "icy or snowy road"};
const light = deg => deg >= 0 ? "daylight" : deg > -6 ? "twilight" : "dark";
const conditions = e => `${weatherNames[e.weather]}, ${surfaceNames[e.road_surface]}, ${light(e.sun_elevation_deg)}`;
const compass = deg => ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round(deg / 45) % 8];
const sunText = e => `${Math.abs(e.sun_elevation_deg).toFixed(0)}° ${e.sun_elevation_deg >= 0 ? "above" : "below"} the horizon in the ${compass(e.sun_azimuth_deg)}`;
const percent = p => p > 0 && p < .0005 ? "<0.1%" : `${(100 * p).toFixed(1)}%`;
const SUN_LOW = -90, SUN_ROWS = 36;      // 5 degree bands of the drawing
// Sun position as probabilities per 5 x 10 degrees; only = one combination of weather and surface, or null for all.
function sunChart(only, dots) {
  const P = environment.weather_surface_probability.flat(), total = only === null ? P.reduce((a, b) => a + b) : P[only];
  const bands = Array(36).fill(0), cells = [];
  P.forEach((p, i) => { if (only === null || i === only) environment.sun_elevation.probability[i].forEach((q, k) => { bands[Math.floor(k / 5)] += p * q / total; }); });
  bands.forEach((p, b) => environment.sun_azimuth.probability[b].forEach((q, a) => {
    const j = b - (SUN_LOW + 90) / 5;
    if (p * q > 1e-6 && j >= 0 && j < SUN_ROWS) cells.push([a, j, p * q]);
  }));
  return chart({view: [[0, 360], [SUN_LOW, -SUN_LOW]], cells}, "Sun azimuth", "Sun elevation (°)", dots, {
    nx: 36, ny: SUN_ROWS, tip: percent, shade: (n, max) => .95 * Math.sqrt(n / max),
    xTicks: [[0, "North"], [90, "East"], [180, "South"], [270, "West"], [360, "North"]], yTicks: [-90, -60, -30, 0, 30, 60, 90].map(v => [v, v]), base: 0});
}
function showEnvironment() {
  const P = environment.weather_surface_probability;
  const show = only => {
    for (const b of $("conditions").querySelectorAll("button")) b.setAttribute("aria-pressed", b.dataset.i === String(only ?? ""));
    const i = only === null ? null : [environment.weather[Math.floor(only / 3)], environment.road_surface[only % 3]];
    $("sunTitle").textContent = `Sun position: ${i ? `${weatherNames[i[0]].toLowerCase()}, ${surfaceNames[i[1]]}` : "all conditions"}`;
    $("sun").innerHTML = sunChart(only, [])[0];
  };
  const most = Math.max(...P.flat());
  $("conditions").innerHTML = `<tr><td></td>${environment.road_surface.map(s => `<th>${words(surfaceNames[s])}</th>`).join("")}</tr>`
    + P.map((r, w) => `<tr><th>${weatherNames[environment.weather[w]]}</th>${r.map((p, s) => `<td><button data-i="${3 * w + s}" style="background:rgba(59,130,196,${(.05 + .7 * Math.sqrt(p / most)).toFixed(2)})">${percent(p)}</button></td>`).join("")}</tr>`).join("")
    + `<tr><th></th><td colspan="3"><button data-i="" class="wide">All conditions</button></td></tr>`;
  $("conditions").onclick = ({target: b}) => { if (b.dataset.i !== undefined) show(b.dataset.i === "" ? null : +b.dataset.i); };
  show(null);
  const country = {uk_stats19: "UK", fr_baac: "France", belgium_statbel_geolocation: "Belgium"};
  const records = index.environment.records, used = Object.values(records).reduce((a, r) => a + r.used, 0), k = environment.settings;
  table("envMethod", [
    ["Data", `${count(environment.records)} police-recorded crashes of the type ${index.functional.find(f => f.id === environment.scenario_id).label.replace(/ \| /g, ", ")}: ${list(Object.entries(environment.records_by_source).map(([s, n]) => `${country[s]} ${count(n)}`))}. All types together have ${count(used)} usable crashes.`],
    ["Weather and road surface", "Share of each of the 15 combinations in the records."],
    ["Sun elevation", "Calculated from the time and the coordinates of each crash, then smoothed with a kernel density for each combination."],
    ["Sun azimuth", "Share of each direction at that elevation. At a given elevation, weather adds almost nothing."],
    ["Few records", `Each part is mixed with all crashes. The records of this scenario weigh n / (n + k), where n is their number. Cross-validation gave k = ${count(k.k_cells)} for the combinations, ${count(k.k_elevation)} for the elevation and ${count(k.k_azimuth)} for the azimuth.`],
    ["Meaning", "Conditions in recorded crashes, not on the road in general. The UK has the largest share."]
  ]);
  // the drawn scenarios of this group against the distribution
  const s = group.sampling, D = s.environment.weather_surface, sum = a => a.reduce((x, y) => x + y, 0);
  const below = sum(P.flat().map((p, i) => p * sum(environment.sun_elevation.probability[i].slice(0, 90))));
  $("envDrawn").textContent = `${count(s.valid)} valid`;
  $("envCompare").innerHTML = [...environment.weather.map((w, i) => [weatherNames[w], sum(P[i]), sum(D[i])]),
    ...environment.road_surface.map((r, j) => [words(surfaceNames[r]), sum(P.map(x => x[j])), sum(D.map(x => x[j]))]),
    ["Sun below the horizon", below, s.environment.sun_below_horizon]
  ].map(([a, p, n]) => `<tr><td>${a}</td><td class="num">${percent(p)}</td><td class="num">${percent(n / s.valid)} (${n})</td></tr>`).join("");
}
function drawnSun() {
  const dots = [...group.cases.filter(c => c !== row), ...(row ? [row] : [])].map(c => ({x: c.environment.sun_azimuth_deg, y: c.environment.sun_elevation_deg, id: c.id,
    tip: `Scenario ${c.id}: ${conditions(c.environment)}, sun ${sunText(c.environment)}`, on: c === row}));
  $("sunDrawn").innerHTML = sunChart(null, dots)[0];
}
async function loadStats(ticket = ++request) {
  const folder = `stats/${keyOf(logical.logical_id)}/${group.key}/`;
  const [source, drawn] = await Promise.all(["source", "drawn"].map(scope => load(`${folder}${scope}.json`)));
  if (ticket !== request) return false;
  stats = {source, drawn};
  return true;
}

// ---------------------------------------------------------------- joint distribution
function ticks(a, b) {
  const raw = (b - a) / 5, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map(k => k * p).find(s => s >= raw * .999);
  const out = [];
  for (let v = Math.ceil(a / step) * step; v <= b; v += step) out.push(Number(v.toPrecision(10)) || 0);
  return out;
}
function pair(table, x, y) {
  const direct = table.pairs[`${x}|${y}`], p = direct || table.pairs[`${y}|${x}`];
  if (!p || direct) return p;
  return {...p, view: [p.view[1], p.view[0]], cells: p.cells.map(([i, j, n]) => [j, i, n])};
}
// Counts of two values with their single distributions. dots: [{x, y, id, text, on}]. Returns [svg, number of dots outside].
// o: number of bins, text for a count, opacity, own ticks, and a line at the value `base`.
function chart(p, xTitle, yTitle, dots, o = {}) {
  const [[x0, x1], [y0, y1]] = p.view, L = 68, T = 80, W = 470, H = 260, B = T + H, nx = o.nx || 40, ny = o.ny || 40, cw = W / nx, ch = H / ny;
  const px = v => L + W * (v - x0) / (x1 - x0), py = v => B - H * (v - y0) / (y1 - y0);
  let svg = `<rect x="${L}" y="${T}" width="${W}" height="${H}" fill="white"/>`;
  for (const [v, text] of o.xTicks || ticks(x0, x1).map(v => [v, v])) svg += `<path d="M${px(v)} ${T}V${B}" stroke="#d6dade"/><text x="${px(v)}" y="${B + 20}" text-anchor="middle">${text}</text>`;
  for (const [v, text] of o.yTicks || ticks(y0, y1).map(v => [v, v])) svg += `<path d="M${L} ${py(v)}H${L + W}" stroke="#d6dade"/><text x="${L - 8}" y="${py(v) + 5}" text-anchor="end">${text}</text>`;
  const max = Math.max(...p.cells.map(c => c[2])), mx = Array(nx).fill(0), my = Array(ny).fill(0);
  const tip = n => `<title>${o.tip ? o.tip(n) : `${n} sample${n > 1 ? "s" : ""}`}</title>`;
  for (const [i, j, n] of p.cells) {
    mx[i] += n;
    my[j] += n;
    const dark = o.shade ? o.shade(n, max) : max > 1 ? .18 + .72 * Math.log(n) / Math.log(max) : .4;
    svg += `<rect x="${L + i * cw}" y="${B - (j + 1) * ch}" width="${cw}" height="${ch}" fill="#1f5e99" fill-opacity="${dark.toFixed(2)}">${tip(n)}</rect>`;
  }
  const hx = Math.max(...mx), hy = Math.max(...my);
  mx.forEach((n, i) => { if (n) svg += `<rect x="${L + i * cw + .5}" y="${T - 6 - 60 * n / hx}" width="${cw - 1}" height="${60 * n / hx}" fill="#3b82c4">${tip(n)}</rect>`; });
  my.forEach((n, j) => { if (n) svg += `<rect x="${L + W + 6}" y="${B - (j + 1) * ch + .5}" width="${60 * n / hy}" height="${ch - 1}" fill="#3b82c4">${tip(n)}</rect>`; });
  svg += `<text x="${L + W / 2}" y="${B + 46}" text-anchor="middle">${esc(xTitle)}</text><text transform="translate(16 ${T + H / 2}) rotate(-90)" text-anchor="middle">${esc(yTitle)}</text>`;
  if (o.base !== undefined) svg += `<path d="M${L} ${py(o.base)}H${L + W}" stroke="#1b1f23" stroke-width="1.5"/>`;
  let hidden = 0;
  for (const d of dots) {
    if (d.x === null || d.y === null || d.x < x0 || d.x > x1 || d.y < y0 || d.y > y1) { hidden++; continue; }
    svg += `<circle${d.id ? ` data-id="${d.id}"` : ""} cx="${px(d.x)}" cy="${py(d.y)}" r="${d.on ? 10 : 7}" fill="${d.on ? "#e8b422" : "#1f5e99"}"><title>${esc(d.tip || `${d.text}: ${num(d.x)} / ${num(d.y)}`)}</title></circle>`;
  }
  return [svg, hidden];
}
function plot() {
  const [xn, yn] = axes, names = [xn, yn].map(n => n && title(column(n))), scope = $("scope").value;
  const p = xn && yn && pair(stats[scope], xn, yn), whole = xn && yn && pair(stats.source, xn, yn);
  if (!p || !whole) {
    $("plot").innerHTML = `<text x="300" y="190" text-anchor="middle">${group.drawn_columns.length < 2 ? "Too few cases for a distribution" : "No scenario has both values"}</text>`;
    $("plotNote").textContent = "";
    return;
  }
  for (const b of $("matrix").querySelectorAll("button")) b.setAttribute("aria-pressed", [b.dataset.x, b.dataset.y].every(n => axes.includes(n)));
  $("pairTitle").textContent = `${column(xn).label} and ${column(yn).label.charAt(0).toLowerCase() + column(yn).label.slice(1)}`;
  $("pairPlot").innerHTML = chart(whole, ...names, [])[0];
  const outside = q => q.outside ? ` ${count(q.outside)} lie outside the plotted range.` : "";
  $("pairNote").textContent = `${count(whole.n)} ${replayed() ? "recorded cases" : "samples"}. Darker means more, on a log scale.${outside(whole)}`
    + (whole.n >= MIN_CORRELATION && whole.spearman !== null ? ` Rank correlation ${whole.spearman.toFixed(2)}.` : " Too few cases for a correlation.");
  if (!samplingView) return;
  const dots = [...group.cases.filter(c => c !== row), ...(row ? [row] : [])].map(c => ({x: c.values[xn], y: c.values[yn], id: c.id, text: `Scenario ${c.id}`, on: c === row}));
  const [svg, hidden] = chart(p, ...names, dots);
  $("plot").innerHTML = svg;
  $("plotNote").textContent = `The shading shows ${scope === "source" ? `the distribution of the logical scenario (${count(p.n)} ${replayed() ? "cases" : "samples"})` : `the ${count(p.n)} valid scenarios`}. Each dot is a scenario that can be replayed.${hidden ? ` ${hidden} of them ${hidden === 1 ? "lies" : "lie"} outside this view.` : ""}`;
}
function values() {
  const line = (o, k, v) => `<tr style="background:${FILL[o]}"><td>${chip(o)} ${esc(k)}</td><td class="num">${v}</td></tr>`;
  $("values").innerHTML = !row ? "" : group.drawn_columns.map(column).sort((a, b) => order(a.owner) - order(b.owner)).map(c => line(c.owner, title(c), num(row.values[c.name]))).join("")
    + [["Weather", weatherNames[row.environment.weather]], ["Road surface", words(surfaceNames[row.environment.road_surface])],
      ["Sun elevation (°)", row.environment.sun_elevation_deg.toFixed(1)], ["Sun azimuth (°)", row.environment.sun_azimuth_deg.toFixed(1)]].map(([k, v]) => line("Environment", k, v)).join("");
  drawnSun();
}

// ---------------------------------------------------------------- files
function concreteExcerpt(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml"), all = t => [...doc.getElementsByTagName(t)];
  const speed = all("Event").find(e => /_seg00$/.test(e.getAttribute("name")));
  const parts = [all("RoadNetwork")[0], all("EnvironmentAction")[0], all("Private")[0], all("Dimensions")[0], speed?.getElementsByTagName("SpeedAction")[0]];
  return parts.filter(Boolean).map(e => new XMLSerializer().serializeToString(tidy(e.cloneNode(true)))).join("\n<!-- … -->\n")
    .replace(/(-?\d+\.\d{3})\d+/g, "$1");
}
function tidy(e, depth = 0) {            // one element per line
  const kids = [...e.children], doc = e.ownerDocument;
  for (const t of [...e.childNodes]) if (t.nodeType === 3) t.remove();
  for (const k of kids) { e.insertBefore(doc.createTextNode("\n" + "  ".repeat(depth + 1)), k); tidy(k, depth + 1); }
  if (kids.length) e.append(doc.createTextNode("\n" + "  ".repeat(depth)));
  return e;
}
async function files(ticket = request) {
  const text = await load(`${caseDir()}${row.id}.xosc`, "text");
  if (ticket !== request) return;
  const parts = [
    ["road.xodr", "The standard map in OpenDRIVE 1.7, with linked lanes and junctions. Crosswalks, stop lines, signs and lights have standard types, so each simulator draws them in its own style.", group.excerpts.road, ""],
    ["scenario.xosc", "One file with all values of this scenario. It links to the road, sets the environment, and gives every road user a body, a start, a path and its speeds.", concreteExcerpt(text),
      "esmini --window 60 60 1200 700 --osc scenario.xosc --collision"],
    ["distribution.xosc", `The template stays the same for all scenarios. This value set turns it into scenario ${row.id}.`, valueSet(scene),
      `esmini --window 60 60 1200 700 --osc template.xosc --param_dist distribution.xosc --param_permutation ${group.cases.indexOf(row)} --collision`]
  ];
  const [name, info, xml, command] = parts[tab];
  $("filename").textContent = name;
  $("fileText").textContent = info;
  $("xml").innerHTML = paint(xml);
  $("xml").scrollTop = 0;
  $("command").textContent = command || parts[1][3];
}
buttons("tabs", ["Road", "One file with all values", "Template and value set"], 1, i => { tab = i; if (scene) guard(files()); });
tab = 1;
function downloads(id, links) {
  const prefix = `${keyOf(logical.logical_id)}__${group.key}__`;
  $(id).replaceChildren(...Object.entries(links).map(([name, file]) => {
    const a = document.createElement("a");
    a.className = "download";
    a.textContent = name + " ↓";
    a.href = DATA + caseDir() + file;
    // the XML files refer to each other by name, so only archives get a longer one
    a.download = file.endsWith(".zip") ? prefix + file : name === "scenario.xosc" ? name : file;
    return a;
  }));
}

// ---------------------------------------------------------------- replay: x right, y up, metres
function roadPoint(r, s, o) {
  const k = r.curvature || 0, h = r.hdg + k * s;
  const x = k ? r.x + (Math.sin(h) - Math.sin(r.hdg)) / k : r.x + Math.cos(r.hdg) * s;
  const y = k ? r.y - (Math.cos(h) - Math.cos(r.hdg)) / k : r.y + Math.sin(r.hdg) * s;
  return [x - Math.sin(h) * o, y + Math.cos(h) * o];
}
function widthAt(r, s) {
  const p = r.lane_widths;
  if (!p) return r.lane_width;
  for (let i = 1; i < p.length; i++) if (s <= p[i][0]) return p[i - 1][1] + (p[i][1] - p[i - 1][1]) * (s - p[i - 1][0]) / (p[i][0] - p[i - 1][0]);
  return p[p.length - 1][1];
}
const line = pts => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)} ${(-y).toFixed(2)}`).join("");
function stations(r, a, b) {
  const n = r.curvature || r.lane_widths ? 24 : 1;
  return Array.from({length: n + 1}, (_, i) => a + (b - a) * i / n);
}
function open(gaps, length) {            // the parts of a marking outside its gaps
  const out = [];
  let s = 0;
  for (const [a, b] of gaps || []) {
    if (a > s) out.push([s, a]);
    s = Math.max(s, b);
  }
  if (s < length) out.push([s, length]);
  return out;
}
function roadSvg() {
  if (map.svg) return map.svg;
  let surface = "", marks = "";
  for (const r of map.roads) {
    const at = stations(r, 0, r.length);
    surface += `<path d="${line([...at.map(s => roadPoint(r, s, r.n_left * widthAt(r, s))), ...at.slice().reverse().map(s => roadPoint(r, s, -r.n_right * widthAt(r, s)))])}Z"/>`;
    const mark = (gaps, o, style) => {
      for (const [a, b] of open(gaps, r.length)) marks += `<path d="${line(stations(r, a, b).map(s => roadPoint(r, s, o)))}" ${style}/>`;
    };
    if (r.kind === "fillet") { mark([], 0, 'stroke="#eee"'); continue; }
    const [gl, gr] = r.edge_gaps || [r.marking_gaps, r.marking_gaps];
    for (let k = -r.n_right; k <= r.n_left; k++) {
      const outer = k === -r.n_right || k === r.n_left;
      mark(outer ? (k > 0 ? gl : gr) : r.marking_gaps, k * r.lane_width, outer ? 'stroke="#eee"' : k ? 'stroke="#ffffff90" stroke-dasharray="3 6"' : 'stroke="#f2d36b"');
    }
  }
  const f = map.furniture, area = pts => `<path d="${line(pts)}Z"/>`;
  const signals = f.signals.map(g => {    // seen from above, drawn larger than life; the arrow side faces the traffic
    const at = `transform="translate(${g.x} ${-g.y}) rotate(${-g.h * 180 / Math.PI})"`;
    return g.kind === "traffic_light"
      ? `<g ${at}><title>Traffic light, flashing yellow</title><rect x="-.4" y="-1" width=".8" height="2" rx=".2" fill="#15181a" stroke="#ddd" stroke-width=".08"/><circle cy="-.6" r=".24" fill="#5a2320"/><circle r=".26" fill="#ffc531"/><circle cy=".6" r=".24" fill="#1f4a2c"/></g>`
      : g.kind === "give_way"
        ? `<g transform="translate(${g.x} ${-g.y})"><title>Give way</title><path d="M-.95-.8H.95L0 .85Z" fill="#fff" stroke="#d9473b" stroke-width=".3" stroke-linejoin="round"/></g>`
        : `<g transform="translate(${g.x} ${-g.y})"><title>Pedestrian crossing</title><rect x="-.8" y="-.8" width="1.6" height="1.6" rx=".15" fill="#1f62b5" stroke="#fff" stroke-width=".1"/><path d="M0-.5L.55.45H-.55Z" fill="#fff"/></g>`;
  }).join("");
  return map.svg = `<g fill="#767b7c">${f.sidewalks.map(area).join("")}</g><g fill="#3a3f44" stroke="#3a3f44" stroke-width=".05">${surface}</g><g fill="none" stroke-width=".14">${marks}</g><g fill="#eee">${f.marks.map(area).join("")}</g>${signals}`;
}
function pose(track, id, t) {
  const T = track.t, F = track[id], k = T.findIndex(v => v >= t);
  if (k < 0) return F[F.length - 1];
  if (k === 0) return F[0];
  const a = F[k - 1], b = F[k], u = (t - T[k - 1]) / (T[k] - T[k - 1]);
  const dh = Math.atan2(Math.sin(b[2] - a[2]), Math.cos(b[2] - a[2]));
  return [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1]), a[2] + u * dh];
}
const shownTrack = () => scene[$("source").value];
const contactsOf = source => source === "commonroad" ? scene.commonroad.contacts : scene.contacts;
const endTime = (source = $("source").value) => contactsOf(source).at(-1).t;
const list = items => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
function drivenSpeed(a, t) {              // from the positions of the vehicle model
  const u = Math.max(0, Math.min(t, endTime() - .05) - .1), w = u + .15, [p, q] = [u, w].map(x => pose(scene.commonroad, a.id, x));
  return Math.hypot(p[0] - q[0], p[1] - q[1]) / (w - u);
}
function speed(a, t) {                   // a step has two points at the same time: the later one counts
  const k = a.speed.findLastIndex(p => p[0] <= t), p = a.speed[k], q = a.speed[k + 1];
  return q ? p[1] + (q[1] - p[1]) * (t - p[0]) / (q[0] - p[0]) : p[1];
}
const placed = (x, y, h, l, w) => `transform="translate(${x} ${-y}) rotate(${-h * 180 / Math.PI})" x="${-l / 2}" y="${-w / 2}" width="${l}" height="${w}"`;
function body(actor, [x, y, h], color) {
  const l = actor.length, w = actor.width;
  const glass = ["car", "van", "bus", "other"].includes(actor.type)
    ? `<rect x="${l * .08}" y="${-w * .4}" width="${l * .16}" height="${w * .8}" fill="#192735"/><rect x="${-l * .36}" y="${-w * .38}" width="${l * .1}" height="${w * .76}" fill="#192735"/>` : "";
  return `<g transform="translate(${x} ${-y}) rotate(${-h * 180 / Math.PI})"><rect x="${-l / 2}" y="${-w / 2}" width="${l}" height="${w}" rx="${Math.min(l, w) * .18}" fill="${color}"/>${glass}</g>`;
}
function picture(t, box, source) {
  const unit = box.w / 660, shown = scene[source];
  const poses = scene.actors.map(a => pose(shown, a.id, t));
  let svg = roadSvg();
  scene.actors.forEach((a, i) => { svg += `<path d="${line(shown[a.id])}" fill="none" stroke="${COLORS[i]}" stroke-width="${1.6 * unit}" stroke-dasharray="${5 * unit} ${4 * unit}"/>`; });
  for (const o of scene.obstacles) svg += `<rect ${placed(o.x, o.y, o.h, o.length, o.width)} fill="#d9473b"/>`;
  scene.actors.forEach((a, i) => {
    svg += body(a, poses[i], COLORS[i]);
  });
  scene.actors.forEach((a, i) => { svg += `<text x="${poses[i][0]}" y="${-poses[i][1] - a.width / 2 - 8 * unit}" font-size="${17 * unit}" font-weight="700" text-anchor="middle" fill="white" stroke="#202428" stroke-width="${3 * unit}" paint-order="stroke">${a.id}</text>`; });
  for (const c of contactsOf(source).filter(c => t >= c.t - 1e-3)) {
    const i = scene.actors.findIndex(a => a.id === c.pair[0]), q = poses[scene.actors.findIndex(a => a.id === c.pair[1])];
    const [x, y, h] = poses[i], l = scene.actors[i].length / 2;
    const p = q ? [(x + q[0]) / 2, (y + q[1]) / 2] : [x + Math.cos(h) * l, y + Math.sin(h) * l];
    svg += `<circle cx="${p[0]}" cy="${-p[1]}" r="${Math.max(2.2, 20 * unit)}" fill="none" stroke="#ff6860" stroke-width="${3.5 * unit}"/>`;
  }
  return svg;
}
function bounds(points, ratio, margin, least) {
  const xs = points.map(p => p[0]), ys = points.map(p => -p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const w = Math.max(x1 - x0 + 2 * margin, (y1 - y0 + 2 * margin) * ratio, least);
  return {x: (x0 + x1 - w) / 2, y: (y0 + y1 - w / ratio) / 2, w, h: w / ratio};
}
const viewBox = b => `${b.x} ${b.y} ${b.w} ${b.h}`;
const fitView = () => { view = bounds(scene.actors.flatMap(a => scene.reference[a.id]), 660 / 380, 8, 30); follow = false; };
function draw() {
  if (!scene) return;
  const t = $("seek").value / 1000 * endTime();
  if (follow) view = bounds(scene.actors.map(a => pose(shownTrack(), a.id, t)), 660 / 380, 8, 36);
  $("road").setAttribute("viewBox", viewBox(view));
  $("road").innerHTML = picture(t, view, $("source").value);
  $("clock").textContent = `${t.toFixed(2)} / ${endTime().toFixed(2)} s`;
  const text = scene.actors.map(a => `${a.id} ${($("source").value === "commonroad" && a.id in scene.commonroad.off_m ? drivenSpeed(a, t) : speed(a, t)).toFixed(1)} m/s`);
  if (scene.actors.length > 1) {
    for (const c of scene.contacts) {
      const [p, q] = c.pair.map(id => pose(shownTrack(), id, t));
      text.push(`${Math.hypot(p[0] - q[0], p[1] - q[1]).toFixed(1)} m between centres${scene.contacts.length > 1 ? ` ${c.pair.join("–")}` : ""}`);
    }
  } else {
    const [p, q] = [t, endTime()].map(u => pose(shownTrack(), scene.actors[0].id, u));
    text.push(`${Math.hypot(p[0] - q[0], p[1] - q[1]).toFixed(1)} m to contact`);
  }
  $("readout").textContent = text.join("   ");
}
function motionNote() {
  const d = scene.commonroad, off = Object.entries(d.off_m), shift = d.contacts[0].t - scene.contacts[0].t;
  $("motionNote").textContent = {reference: "The planned path.", esmini: "The path that esmini plays from the scenario file. It follows the plan exactly, without tyres or inertia.",
    commonroad: off.length ? `Driven by the vehicle model: ${list(off.map(([id, m]) => `${id}, at most ${m < .01 ? "0.01" : m.toFixed(2)} m from the plan`))}. ${off.length < scene.actors.length ? "The others move as planned. " : ""}First contact ${Math.abs(shift) < .005 ? "at the planned time" : `${Math.abs(shift).toFixed(2)} s ${shift > 0 ? "later" : "earlier"} than planned`}.`
      : "Nobody here is driven by the vehicle model, because it would match the plan or does not cover this type of road user."}[$("source").value];
}
function stop() {
  cancelAnimationFrame(frame);
  frame = null;
  $("play").textContent = "Play";
}
function tick(time) {
  const p = Number($("seek").value) + (time - last) * $("rate").value / endTime();
  last = time;
  $("seek").value = p;
  draw();
  if (p >= 1000) stop();
  else frame = requestAnimationFrame(tick);
}
$("play").onclick = () => {
  if (frame) return stop();
  if (Number($("seek").value) >= 1000) $("seek").value = 0;
  last = performance.now();
  $("play").textContent = "Pause";
  frame = requestAnimationFrame(tick);
};
$("seek").oninput = () => { stop(); draw(); };
$("reset").onclick = () => { $("seek").value = 0; $("seek").oninput(); };
$("end").onclick = () => { $("seek").value = 1000; $("seek").oninput(); };
$("source").onchange = () => { motionNote(); draw(); };
function zoom(factor) {
  const w = Math.min(1000, Math.max(8, view.w * factor)), f = w / view.w;
  follow = false;
  view = {x: view.x + view.w * (1 - f) / 2, y: view.y + view.h * (1 - f) / 2, w, h: view.h * f};
  draw();
}
$("zoomIn").onclick = () => zoom(.7);
$("zoomOut").onclick = () => zoom(1 / .7);
$("fit").onclick = () => { fitView(); draw(); };
$("follow").onclick = () => { follow = true; draw(); };
let drag;
$("road").onpointerdown = e => { drag = [e.clientX, e.clientY]; $("road").setPointerCapture(e.pointerId); };
$("road").onpointermove = e => {
  if (!drag) return;
  const k = view.w / $("road").clientWidth;
  follow = false;
  view.x -= (e.clientX - drag[0]) * k;
  view.y -= (e.clientY - drag[1]) * k;
  drag = [e.clientX, e.clientY];
  draw();
};
$("road").onpointerup = $("road").onpointercancel = () => { drag = null; };

// ---------------------------------------------------------------- one scenario
async function choose(i, push = true, ticket = ++request) {
  stop();
  const n = group.cases.length, item = group.cases[(i + n) % n];
  const data = await load(`${caseDir()}${item.id}.json`);
  if (ticket !== request) return;
  row = item;
  scene = data;
  $("row").value = row.id;
  $("heroName").textContent = $("caseName").textContent = `${behaviour(logical.behaviour)} · ${row.id}`;
  $("heroValues").textContent = scene.actors.map(a => `${a.id} ${num(a.v0)} m/s`).join(" · ");
  const hero = bounds(scene.actors.map(a => scene.reference[a.id].at(-1)), 660 / 230, 8, 42);
  $("heroRoad").setAttribute("viewBox", viewBox(hero));
  $("heroRoad").innerHTML = picture(endTime("reference"), hero, "reference");
  $("position").textContent = `${group.cases.indexOf(row) + 1} / ${n}`;
  const change = a => Math.abs(a.a) < .05 ? "keeps its speed" : `${a.a > 0 ? "accelerates" : "brakes"} at ${num(Math.abs(a.a), 2)} m/s² to ${num(a.v1)} m/s`;
  const E = scene.environment, V = E.parameters;
  $("conditionsNow").innerHTML = [weatherNames[E.weather], words(surfaceNames[E.road_surface]), `${words(light(E.sun_elevation_deg))}, sun ${E.sun_elevation_deg.toFixed(0)}°`].map(t => `<span>${t}</span>`).join("");
  $("details").innerHTML = `<p><b>Environment</b> ${conditions(E)}. The sun is ${sunText(E)}. Presets for this weather: visual range ${count(V.Env_visual_range_m)} m, ${V.Env_precipitation === "dry" ? "no rain or snow" : `${V.Env_precipitation} at ${V.Env_precipitation_mmh} mm/h`}, illuminance ${count(V.Env_illuminance_lx)} lx.</p>` + scene.actors.map(a => `<p><b>${a.id}</b> ${esc(words(a.type))}${a.role === a.type || a.role.startsWith("road_user") ? "" : ` (${esc(a.role.replace(/_/g, " "))})`}, ${num(a.length)} m long. Starts at ${num(a.v0)} m/s${a.start_m > .05 ? `, ${num(a.start_m)} m before the meeting place,` : ""} and ${change(a)}.</p>`).join("")
    + (scene.contacts.length > 1
      ? scene.contacts.map((c, i) => `<p>${i ? "Second" : "First"} contact at <b>${c.t.toFixed(2)} s</b>, ${list(c.pair)}.${i ? "" : ` They then move on together at ${num(speed(scene.actors.find(a => a.id === c.pair[0]), endTime("reference") - .001))} m/s.`}</p>`).join("")
      : `<p>First contact at <b>${endTime("reference").toFixed(2)} s</b>.</p>`)
    + `<small>${replayed() ? "Speeds, sizes and timing are those of one recorded case." : "Speeds, sizes and timing come from one drawn set of values."} Starts follow from them. The environment was drawn separately. Scenario ${esc(scene.concrete_id)}.</small>`;
  downloads("concreteLinks", {"road.xodr": "road.xodr", "scenario.xosc": `${row.id}.xosc`, "Both (ZIP)": `${row.id}.zip`, "Template and value sets (ZIP)": "logical.zip"});
  values();
  plot();
  await files(ticket);
  if (ticket !== request) return;
  motionNote();
  fitView();
  follow = view.w > 90;                  // on a long drive the bodies would be too small
  $("reset").click();
  remember(push);
}
const count = v => Number(v).toLocaleString("en");
// ---------------------------------------------------------------- events and start
const guard = p => Promise.resolve(p).catch(e => {
  console.error(e);
  $("description").textContent = `Could not load the data (${e.message}). Open this page through a web server and reload.`;
});
$("plot").onclick = e => { if (e.target.dataset.id) guard(choose(group.cases.findIndex(c => c.id === e.target.dataset.id))); };
$("sunDrawn").onclick = $("plot").onclick;
$("row").onchange = () => guard(choose($("row").selectedIndex));
$("prev").onclick = () => guard(choose(group.cases.indexOf(row) - 1));
$("next").onclick = () => guard(choose(group.cases.indexOf(row) + 1));
for (const id of ["x", "y"]) $(id).onchange = () => {
  const other = $(id === "x" ? "y" : "x");
  if (other.value === $(id).value) other.selectedIndex = (other.selectedIndex + 1) % other.length;
  setAxes($("x").value, $("y").value);
};
$("family").onchange = () => { fillVariants(); guard(select($("variant").value)); };
$("variant").onchange = () => guard(select($("variant").value));
$("group").onchange = () => guard(selectGroup());
$("scope").onchange = plot;
$("search").oninput = () => {
  const current = index.logical.find(l => l.id === logical?.logical_id);
  if (!fillFamilies(current?.functional).length) {
    options("family", [["", "No match"]]);
    options("variant", [["", "No match"]]);
    return;
  }
  fillVariants(current?.id);
  if ($("variant").value !== current?.id) guard(select($("variant").value, null, null, false));
};
function fromAddress() {
  const q = new URLSearchParams(location.search), id = q.get("logical");
  const known = index.logical.some(l => l.id === id);
  $("search").value = "";
  return select(known ? id : "motor+motor__rear_end__jct__v2", q.get("set"), q.get("case"), false);
}
addEventListener("popstate", () => {
  // following an in-page link also fires popstate; the selection is unchanged then
  const q = new URLSearchParams(location.search);
  if (q.get("logical") !== logical?.logical_id || q.get("set") !== (group?.set_id ?? null) || q.get("case") !== (row?.id ?? null)) guard(fromAddress());
});
guard(load("index.json").then(data => {
  index = data;
  const c = index.counts;
  $("counts").innerHTML = samplingView
    ? `<strong>${c.instances}</strong> concrete scenarios available for replay.`
    : `<strong>${c.filled} of ${c.logical}</strong> logical scenarios have parameter data.`;
  return fromAddress();
}));
