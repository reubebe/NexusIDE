import {loadConfig,saveConfig} from './config.js';import {listAgents} from './agents.js';import {listCliAccounts} from './cli-accounts.js';import {recentState,safeName,readState} from './state.js';
import {credentialEndpointAllowed} from './provider-catalog.js';import {PROVIDER_SUITE,providerFingerprint} from './provider-verification.js';
const loopback=url=>{try{return['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);}catch{return false;}};
/** Connection type from configuration alone; a subscription never authorizes API calls. */
export function connectionType(p){
 if(p.kind==='claude-subscription')return'subscription-cli';if(p.kind==='demo')return'offline-demo';
 const endpoint=p.baseUrl||(p.kind==='anthropic'?'https://api.anthropic.com/v1':'https://api.openai.com/v1');
 if(loopback(endpoint))return'local-endpoint';
 const official=['https://api.openai.com','https://api.anthropic.com','https://generativelanguage.googleapis.com','https://api.x.ai','https://api.deepseek.com','https://api.meta.ai','https://api.moonshot.ai','https://api.moonshot.cn','https://open.bigmodel.cn','https://api.z.ai','https://dashscope-intl.aliyuncs.com','https://dashscope.aliyuncs.com'].includes(new URL(endpoint).origin);
 return official&&(!p.keyEnv||credentialEndpointAllowed(p.keyEnv,endpoint))?'direct-api':'compatible-gateway';
}
/** Status is configured unless a saved live check for this exact profile says otherwise. */
async function connectionStatus(root,id,p,credential){
 if(p.disabled===true)return{status:'disabled',checkedAt:null};
 if(credential==='environment-missing')return{status:'credential-missing',checkedAt:null};
 const receipt=await readState(root,'provider-checks',`${id}.json`,null).catch(()=>null);
 if(!receipt)return{status:'configured',detail:'Not tested. A configured profile is not proof of a working account or entitlement.',checkedAt:null};
 if(receipt.suite!==PROVIDER_SUITE||receipt.fingerprint!==providerFingerprint(p))return{status:'stale',detail:'The profile changed after its last connection test.',checkedAt:receipt.at||null};
 const failed=(receipt.checks||[]).find(c=>c.status==='failed');
 return receipt.verified===true?{status:'verified',detail:'Synthetic connection test passed for this exact profile at the recorded time.',checkedAt:receipt.at}:{status:'failed',detail:failed?.error?.message||'Connection test failed.',errorCode:failed?.error?.code||null,checkedAt:receipt.at||null};
}
export async function accountOverview(root,{home,env=process.env}={}){
 const config=await loadConfig(root),agents=await listAgents(root),runs=await recentState(root,'runs',500,{summary:true});
 const profiles=Object.entries(config.providers).map(([id,p])=>{const matching=runs.filter(r=>r.profile===id),known=matching.filter(r=>r.usage?.reported!==false&&Number.isFinite(r.usage?.input)&&Number.isFinite(r.usage?.output));return{id,label:p.label||id,kind:p.kind,model:p.model,disabled:p.disabled===true,credential:p.keyEnv?(env[p.keyEnv]?'environment-present':'environment-missing'):p.keySecret?'vault-reference':p.kind==='claude-subscription'?'official-cli-identity-binding':'not-required-or-unspecified',keyReference:p.keyEnv||p.keySecret||null,billingMode:p.kind==='claude-subscription'?'subscription':p.kind==='demo'?'synthetic':connectionType(p)==='local-endpoint'?'local':'api-per-token',connection:connectionType(p),endpoint:p.kind==='claude-subscription'?'official CLI':p.kind==='demo'?null:new URL(p.baseUrl||(p.kind==='anthropic'?'https://api.anthropic.com/v1':'https://api.openai.com/v1')).origin,quota:{state:'unknown',source:null,observedAt:null},usage:{source:'Nexus run records',coverage:'Latest 500 stored runs; pre-profile records excluded; no out-of-process usage',runs:matching.length,reportedRuns:known.length,input:known.length?known.reduce((n,r)=>n+r.usage.input,0):null,output:known.length?known.reduce((n,r)=>n+r.usage.output,0):null,unreported:matching.length-known.length,estimatedCost:matching.length&&matching.every(r=>Number.isFinite(r.usage?.estimatedCost))?matching.reduce((n,r)=>n+r.usage.estimatedCost,0):null}};});
 for(const profile of profiles)Object.assign(profile,await connectionStatus(root,profile.id,config.providers[profile.id],profile.credential));
 const routes=[{agent:'Workspace default',profile:config.routes.default||null,source:'workspace-default'},...agents.map(a=>({agent:a.name,profile:a.provider||(Object.hasOwn(config.routes,a.name)?config.routes[a.name]:config.routes.default)||null,source:a.provider?'agent-pin':Object.hasOwn(config.routes,a.name)?'agent-route':'workspace-default'}))].map(r=>({...r,model:config.providers[r.profile]?.model||'runtime environment',disabled:config.providers[r.profile]?.disabled===true}));
 return{observedAt:new Date().toISOString(),profiles,routes,cli:(await listCliAccounts({home})).profiles.map(p=>({id:p.id,label:p.label,provider:p.provider,mode:p.mode,state:'configured; authentication not tested'}))};
}
export async function updateAccountProfile(root,{id,label,disabled}){safeName(id);if(typeof label!=='string'||!label.trim()||label.length>120||typeof disabled!=='boolean')throw new Error('Provide label and enabled state.');const config=await loadConfig(root);if(!Object.hasOwn(config.providers,id))throw new Error('Unknown profile.');config.providers[id]={...config.providers[id],label:label.trim(),disabled};await saveConfig(root,config);return{saved:true};}
