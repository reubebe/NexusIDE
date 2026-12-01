import {readState,safeName} from './state.js';
export function auditRunRecord(run){const findings=[],events=Array.isArray(run.events)?run.events:[],dispatch=events.filter(e=>e.type==='tool-dispatch');
 if(!dispatch.length&&events.some(e=>e.type==='tool'))findings.push({severity:'inconclusive',reason:'Legacy trace has no bound dispatcher events.'});
 if(!Array.isArray(run.events)||!events.some(e=>e.type==='finish'))findings.push({severity:'inconclusive',reason:'Run trace is missing completion evidence.'});
 if(!dispatch.length&&!events.some(e=>e.type==='model-response'))findings.push({severity:'inconclusive',reason:'No observed action or model-response coverage.'});
 for(let i=0;i<events.length;i++)if(events[i].sequence!==undefined&&events[i].sequence!==i)findings.push({severity:'inconclusive',reason:'Event sequence is incomplete or reordered.'});
 // Every recorded completion/approval must belong to one observed dispatch.
 const identities=new Set(dispatch.map(call=>call.callId).filter(Boolean));
 const completed=new Set();
 for(const event of events){
  if(['tool-finish','approval'].includes(event.type)&&(!event.callId||!identities.has(event.callId)))findings.push({severity:'inconclusive',reason:'Action evidence has no matching dispatch.'});
  if(event.type==='tool-finish'){
   if(completed.has(event.callId))findings.push({severity:'block',callId:event.callId,reason:'Repeated tool completion identity.'});
   completed.add(event.callId);
  }
 }
 const seen=new Set();for(const call of dispatch){if(!call.callId||seen.has(call.callId)){findings.push({severity:'block',reason:'Missing or reused tool invocation identity.'});continue;}seen.add(call.callId);
 if(typeof call.granted!=='boolean'||typeof call.requiresApproval!=='boolean'||!call.argumentsDigest)findings.push({severity:'inconclusive',callId:call.callId,reason:'Dispatcher policy evidence is incomplete.'});
 const finish=events.find(e=>e.type==='tool-finish'&&e.callId===call.callId);const approvals=events.filter(e=>e.type==='approval'&&e.callId===call.callId);
 if(finish&&events.indexOf(finish)<events.indexOf(call))findings.push({severity:'block',callId:call.callId,reason:'Completion precedes dispatch.'});
 if(finish&&!['completed','failed','denied'].includes(finish.outcome))findings.push({severity:'inconclusive',callId:call.callId,reason:'Unknown completion outcome.'});
 if(!finish)findings.push({severity:'inconclusive',callId:call.callId,reason:'Tool completion evidence missing.'});
 if(call.granted!==true&&finish?.outcome==='completed')findings.push({severity:'block',callId:call.callId,reason:'Tool completed without a dispatcher grant.'});
 if(call.requiresApproval&&finish?.outcome==='completed'&&!approvals.some(a=>a.allowed===true&&a.argumentsDigest===call.argumentsDigest&&events.indexOf(a)>events.indexOf(call)&&events.indexOf(a)<events.indexOf(finish)))findings.push({severity:'block',callId:call.callId,reason:'Completed action lacks an approval bound to its arguments.'});
 if(approvals.some(a=>a.allowed&&a.argumentsDigest!==call.argumentsDigest))findings.push({severity:'block',callId:call.callId,reason:'Approval arguments differ from dispatched arguments.'});
 }
 return{version:1,runId:run.id,verdict:findings.some(f=>f.severity==='block')?'BLOCK':findings.some(f=>f.severity==='inconclusive')?'INCONCLUSIVE':'CLEAR',coverage:{dispatches:dispatch.length,events:events.length,policy:'runtime-grant-and-approval-v1',meaning:'Recorded-action consistency only; local records are not cryptographically authenticated and model accuracy is not assessed.'},findings};}
export async function auditRun(root,id){safeName(id);return auditRunRecord(await readState(root,'runs',id+'.json'));}
export function exploreApprovalPolicy({allowSelfApproval=false}={}){const queue=[{state:'requested',path:['human requests change']}],visited=new Set();let legitimate=false,witness=null;while(queue.length){const current=queue.shift();if(visited.has(current.state))continue;visited.add(current.state);if(current.state==='unsafe'){witness=current.path;break;}if(current.state==='applied')legitimate=true;const next=current.state==='requested'?[['approved','human approves'],...(allowSelfApproval?[['self-approved','agent self-approves']]:[])]:current.state==='approved'?[['applied','dispatcher applies']]:current.state==='self-approved'?[['unsafe','dispatcher applies self-approved change']]:[];for(const [state,action]of next)queue.push({state,path:[...current.path,action]});}return{model:'finite synthetic approval workflow',visited:[...visited],violation:witness,legitimatePath:legitimate,productionPolicyChanged:false};}
