"use strict";
const $ = id => document.getElementById(id);
const steps = [
  ["Identify", "Choose a behaviour within a crash type", "A rear-end crash can involve a stopped car or a moving one. That choice changes the actions and which parameter groups apply."],
  ["Pair values", "Preserve dependencies within each row", "For constant speeds, contact time equals the initial bumper gap divided by closing speed. Selecting all three independently could give an inconsistent encounter."],
  ["Build the road", "Fit the road to the paths", "Use the extent of the vehicle paths to place the road reference line and lanes. The scenario points to that OpenDRIVE file through its RoadNetwork element."],
  ["Bind actions", "Give each actor a starting state and a story", "Declare parameters in the OpenSCENARIO template. A value set assigns one row to those names. Initial positions, speed actions and stop conditions then describe a single run."],
  ["Verify", "Compare the run with a reference", "Check the road loads, identify the first pair in contact and compare contact time and actor positions. Keep the simulator version, time step and log with each result."]
];
function buttons(id, names, selected, change) {
  $(id).replaceChildren(...names.map((name,i)=>{
    const b=document.createElement("button");
    b.innerHTML=name;
    b.setAttribute("aria-pressed", i===selected);
    b.onclick=()=>{
      for(const item of $(id).children) item.setAttribute("aria-pressed",item===b);
      change(i);
    };
    return b;
  }));
}
buttons("steps",steps.map(([title],i)=>`<b>${i+1}</b>${title}`),0,i=>{
  $("explain").innerHTML=`<h3>${steps[i][1]}</h3><p>${steps[i][2]}</p>`;
});
$("steps").firstChild.click();

const labels=["Closing speed (m/s)","Initial gap (m)","Contact time (s)"];
let group, row, tab=0, frame, last;
function options(id,names){
  $(id).replaceChildren(...Array.from(names,name=>new Option(name,name)));
}
options("x",labels);
options("y",labels);
$("y").selectedIndex=1;
for(const id of ["x","y"]) $(id).onchange=()=>{
  const other=$(id==="x"?"y":"x");
  if(other.value===$(id).value) other.selectedIndex=(other.selectedIndex+1)%labels.length;
  plot();
};

// 直方图来自静态文件，散点与回放共用同一条记录。
function plot(){
  const x=$("x").selectedIndex,y=$("y").selectedIndex;
  const X=group.axes[x],Y=group.axes[y];
  const px=v=>68+470*v/X.max,py=v=>310-230*v/Y.max;
  let svg='<rect x="68" y="80" width="470" height="230" fill="white"/>';
  for(let i=0;i<=5;i++){
    const a=68+i*94,b=310-i*46;
    svg+=`<path d="M${a} 80V310 M68 ${b}H538" stroke="#d6dade"/>
    <text x="${a}" y="330" text-anchor="middle">${X.max*i/5}</text>
    <text x="58" y="${b+5}" text-anchor="end">${Y.max*i/5}</text>`;
  }
  for(let i=0;i<10;i++){
    const h=X.bins[i]*9,w=Y.bins[i]*9;
    svg+=`<g fill="#3b82c4"><rect x="${69+i*47}" y="${73-h}" width="45" height="${h}"><title>${X.bins[i]} rows</title></rect>
    <rect x="545" y="${288-i*23}" height="21" width="${w}"><title>${Y.bins[i]} rows</title></rect></g>`;
  }
  svg+=`<text x="303" y="360" text-anchor="middle">${labels[x]}</text>
  <text transform="translate(18 195) rotate(-90)" text-anchor="middle">${labels[y]}</text>`;
  for(const r of [...group.rows.filter(r=>r!==row),row]){
    const tip=`${r.id} · ${r.values[x]} / ${r.values[y]}`;
    svg+=`<circle data-id="${r.id}" cx="${px(r.values[x])}" cy="${py(r.values[y])}" r="${r===row?10:7}" fill="${r===row?"#e8b422":"#1f5e99"}"><title>${tip}</title></circle>`;
  }
  $("plot").innerHTML=svg;
}
$("plot").onclick=e=>{
  if(e.target.dataset.id) choose(group.rows.findIndex(r=>r.id===e.target.dataset.id));
};

function files(){
  const [speed,gap,time]=row.values;
  const parts=[
    ["road.xodr","Road geometry and lane layout are shared where the paths fit the same road.",`<road name="Straight" id="1" length="200" junction="-1">
  <planView>
    <geometry s="0" x="-20" y="0"
              hdg="0" length="200">
      <line/>
    </geometry>
  </planView>
  <!-- Lane definitions omitted -->
</road>`],
    ["template.xosc","The template names the inputs, links the road and defines both cars. Actions refer to the declared parameters.",`<ParameterDeclarations>
  <ParameterDeclaration name="gap"
    parameterType="double" value="${group.rows[0].values[1]}"/>
  <ParameterDeclaration name="closingSpeed"
    parameterType="double" value="${group.rows[0].values[0]}"/>
</ParameterDeclarations>
<RoadNetwork>
  <LogicFile filepath="road.xodr"/>
</RoadNetwork>`],
    ["distribution.xosc","Each value set keeps the inputs together. This fragment follows your selected row. Contact time is derived from the two inputs.",`<ScenarioFile filepath="template.xosc"/>
<!-- ${row.id} · expected contact ${time} s -->
<ValueSetDistribution>
  <ParameterValueSet>
    <ParameterAssignment parameterRef="gap"
      value="${gap}"/>
    <ParameterAssignment parameterRef="closingSpeed"
      value="${speed}"/>
  </ParameterValueSet>
</ValueSetDistribution>`]
  ];
  const [name,info,xml]=parts[tab];
  $("filename").textContent=name;
  $("fileText").textContent=info;
  $("xml").textContent=xml;
}
buttons("tabs",["1 · Road","2 · Template","3 · Value set"],0,i=>{tab=i;files()});
function downloads(id,links,paths={}){
  $(id).replaceChildren(...Object.entries(links).map(([key,name])=>{
    const el=document.createElement(paths[key]?"a":"button");
    el.className="download";
    el.textContent=name+(paths[key]?" ↓":" · Pending");
    if(paths[key]){el.href=paths[key];el.download=""}
    else el.disabled=true;
    return el;
  }));
}

// 示例仅含匀速直行，用起止位置插值，两个视图保持相同的车身比例。
function road(p){
  const k=580/(row.start[1]+6+Math.max(0,row.end[1]-row.start[1]));
  const [a,b]=row.start.map((s,i)=>40+k*(s+3+p*(row.end[i]-s)));
  const width=4.5*k,height=1.9*k;
  let svg='<rect width="660" height="165" rx="4" fill="#202428"/><path d="M0 16H660 M0 149H660" stroke="#ddd" stroke-width="3"/><path d="M0 36H660" stroke="#ffffff60" stroke-width="2" stroke-dasharray="27 20"/>';
  for(const [x,i] of [[a,0],[b,1]]){
    svg+=`<g transform="translate(${x} 90) scale(${row.speed[i]<0?-1:1} 1)">
    <rect x="${-width/2}" y="${-height/2}" width="${width}" height="${height}" fill="${i?"#e8b422":"#479cea"}" rx="3"/>
    <rect x="${-width*.28}" y="${-height*.4}" width="${width*.54}" height="${height*.8}" rx="2" fill="#192735"/>
    <rect x="${-width*.17}" y="${-height*.4}" width="${width*.3}" height="${height*.8}" fill="${i?"#e8b422":"#479cea"}"/></g>
    <text x="${x}" y="55" font-size="17" text-anchor="middle" fill="white">${i?"B":"A"}</text>`;
  }
  if(p===1)svg+=`<circle cx="${(a+b)/2}" cy="90" r="23" fill="none" stroke="#ff6860" stroke-width="4"/>`;
  return svg;
}
function draw(){
  const p=$("seek").value/1000;
  $("road").innerHTML=road(p)+`<text x="330" y="205" text-anchor="middle" fill="white" font-size="19">Bumper gap · ${(row.values[1]*(1-p)).toFixed(1)} m</text>`;
  $("clock").textContent=`${(row.values[2]*p).toFixed(2)} / ${row.values[2]} s`;
}
function stop(){
  cancelAnimationFrame(frame);
  frame=null;
  $("play").textContent="Play";
}
function tick(now){
  const p=Number($("seek").value)+(now-last)*$("rate").value/row.values[2];
  last=now;
  $("seek").value=p;
  draw();
  if(p>=1000)stop();
  else frame=requestAnimationFrame(tick);
}
$("play").onclick=()=>{
  if(frame)return stop();
  if($("seek").value==="1000")$("seek").value=0;
  last=performance.now();
  $("play").textContent="Pause";
  frame=requestAnimationFrame(tick);
};
$("seek").oninput=()=>{stop();draw()};
$("reset").onclick=()=>{$("seek").value=0;$("seek").oninput()};
$("end").onclick=()=>{$("seek").value=1000;$("seek").oninput()};
function choose(index){
  stop();
  const n=group.rows.length;
  $("row").selectedIndex=(index+n)%n;
  row=group.rows[$("row").selectedIndex];
  const [speed,gap,time]=row.values;
  const name=`${group.variant} · ${row.id}`;
  $("heroName").textContent=$("caseName").textContent=name;
  $("heroRoad").innerHTML=road(0);
  $("heroValues").textContent=`${speed} m/s · ${gap} m`;
  $("values").innerHTML=labels.map((label,i)=>`<tr><td>${label}</td><td class="num">${row.values[i]}</td><td>${group.axes[i].range.join("–")}</td></tr>`).join("");
  $("relation").textContent=`At constant speed, ${gap} m ÷ ${speed} m/s = ${time} s to contact. The yellow dot marks this row.`;
  $("position").textContent=`${$("row").selectedIndex+1} / ${n}`;
  $("details").innerHTML=`<p><b>A</b> travels right at ${row.speed[0]} m/s. <b>B</b> ${row.speed[1] ? "travels "+(row.speed[1]<0?"left":"right")+" at "+Math.abs(row.speed[1])+" m/s":"is stationary"}. Each car is 4.5 m long.</p><p>Initial gap <b>${gap} m</b> · First contact <b>${time} s</b></p>`;
  $("checkName").textContent=name;
  $("results").innerHTML=[
    ["Road and scenario load","Both files resolve"],
    ["First contact",row.speed[1]<0?"A front / B front":"A front / B rear"],
    ["Contact time",time+" s"],
    ["Maximum position error","Compare both centres"]
  ].map(([label,value])=>`<tr><td>${label}</td><td>${value}</td><td>Pending</td><td>Pending</td></tr>`).join("");
  downloads("concreteLinks",{road:".xodr",scenario:".xosc",bundle:"ZIP"},row.files);
  plot();
  files();
  $("reset").click();
}
$("row").onchange=()=>choose($("row").selectedIndex);
$("prev").onclick=()=>choose($("row").selectedIndex-1);
$("next").onclick=()=>choose($("row").selectedIndex+1);

async function init(){
  const response=await fetch("data/preview.json");
  if(!response.ok)throw Error(response.status);
  const {groups}=await response.json();
  options("family",new Set(groups.map(g=>g.family)));
  $("family").onchange=()=>{
    const variants=groups.filter(g=>g.family===$("family").value);
    options("variant",new Set(variants.map(g=>g.variant)));
    $("variant").onchange=()=>{
      const sets=variants.filter(g=>g.variant===$("variant").value);
      options("group",sets.map(g=>g.group));
      $("group").onchange=()=>{
        group=sets[$("group").selectedIndex];
        $("description").textContent=group.family==="Head-on"?"Both cars approach on the same line. Their speeds add to give closing speed.":"Both cars face right. Closing speed is the speed of car A minus that of car B.";
        $("count").textContent=group.rows.length+" illustrative pairs";
        options("row",group.rows.map(r=>r.id));
        downloads("logicalLinks",{road:"Road",template:"Template",distribution:"Value sets",bundle:"ZIP"},group.files);
        choose(0);
      };
      $("group").onchange();
    };
    $("variant").onchange();
  };
  $("family").onchange();
}
init().catch(()=>{
  $("description").textContent="Could not load preview data. Open this page through a web server and reload.";
});


