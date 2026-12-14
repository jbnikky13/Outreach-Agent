// @ts-nocheck -- Node VM test harness uses deliberately lightweight browser-control mocks.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const popupSource = readFileSync("browser-extension/project-bezos-fill/popup.js", "utf8");
const fixtureSource = readFileSync("browser-extension/project-bezos-fill/test-fixtures/non-submitting-employer-form.html", "utf8");

function makeControl({tagName="INPUT",type="text",name="",id="",placeholder="",autocomplete="",label="",value="",options=[]}={}) {
  const events=[];
  return {
    tagName,type,name,id,placeholder,autocomplete,value,options,disabled:false,readOnly:false,labels: label ? [{innerText:label}] : [],
    getAttribute(key) { return key === "aria-label" ? "" : null; },
    dispatchEvent(event) { events.push(event.type); return true; },
    events
  };
}
function runFill(controls,payload) {
  const context={document:{querySelectorAll:()=>controls},HTMLInputElement:{prototype:{}},HTMLTextAreaElement:{prototype:{}},
    Event:class {constructor(type){this.type=type;}}};
  vm.createContext(context);
  vm.runInContext(popupSource,context);
  return context.fillApprovedFields(payload);
}

test("fills only clear exact identity matches and reports remaining controls",()=>{
  const name=makeControl({name:"full_name",label:"Full name"});
  const email=makeControl({type:"email",name:"email",label:"Email address"});
  const auth=makeControl({tagName:"SELECT",type:"select-one",name:"work_authorization",label:"Work authorization",options:[{text:"Yes",value:"yes"}]});
  const consent=makeControl({type:"checkbox",name:"consent",label:"I agree to terms"});
  const file=makeControl({type:"file",name:"resume",label:"CV upload"});
  const summary=runFill([name,email,auth,consent,file],{candidate:{full_name:"Test Candidate",email:"test@example.invalid"},draft:{}});
  assert.equal(name.value,"Test Candidate");
  assert.equal(email.value,"test@example.invalid");
  assert.equal(auth.value,"");
  assert.equal(consent.value,"");
  assert.equal(file.value,"");
  assert.equal(summary.filled,2);
  assert.ok(summary.skippedFields.some(v=>v.includes("Work authorization")));
  assert.ok(summary.manual.some(v=>v.includes("CV upload")));
  assert.ok(summary.manual.some(v=>v.includes("I agree")));
  assert.equal(summary.filledFields.length,2);
});

test("ambiguous question similarity is not filled and is reported uncertain",()=>{
  const field=makeControl({name:"experience",label:"Describe your experience with clinical trials"});
  const result=runFill([field],{candidate:{},draft:{formAnswers:[
    {question:"Describe your experience with clinical trials and research",answer:"Answer A"},
    {question:"Describe your experience with clinical trial operations",answer:"Answer B"}
  ]}});
  assert.equal(field.value,"");
  assert.equal(result.filled,0);
  assert.equal(result.uncertain.length,1);
});

test("select controls require one exact option; partial matches are not accepted",()=>{
  const select=makeControl({tagName:"SELECT",type:"select-one",name:"location",label:"Location",options:[{text:"New York",value:"ny1"},{text:"New York",value:"ny2"}]});
  const result=runFill([select],{candidate:{location:"New York"},draft:{}});
  assert.equal(select.value,"");
  assert.ok(result.manual.some(v=>v.includes("no unique exact option")));
});

test("fixture blocks submission and contains manual-only sensitive controls",()=>{
  assert.match(fixtureSource, /addEventListener\(["']submit["']/);
  assert.match(fixtureSource, /preventDefault\(\)/);
  assert.match(fixtureSource, /Blocked: this fixture never submits or transmits data/);
  assert.match(fixtureSource, /type="checkbox"/);
  assert.match(fixtureSource, /type="file"/);
  assert.match(fixtureSource, /name="work_authorization"/);
  assert.doesNotMatch(fixtureSource, /action=["']https?:/i);
  const script = fixtureSource.split("<script>")[1].split("</script>")[0];
  let prevented = false, output = "";
  const form = { handler: null, addEventListener(type, fn) { this.handler = fn; } };
  const outputNode = { set textContent(value) { output = value; } };
  const fakeDocument = { getElementById(id) { return id === "fixture" ? form : outputNode; } };
  vm.runInNewContext(script, { document: fakeDocument });
  form.handler({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.match(output, /Blocked: this fixture never submits/);
});
