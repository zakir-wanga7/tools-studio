'use strict';
const fs=require('fs'), path=require('path');
const {runJob, AGENTS}=require('./pipeline');
const topic=process.argv[2]||'وادي الملوك';
const id=new Date().toISOString().replace(/[-:T]/g,'').slice(0,14)+'-cli';
const dir=path.join(__dirname,'jobs',id);
fs.mkdirSync(dir,{recursive:true});
const job={id,topic,dir,status:'running',events:[],agents:{},output:{}};
for(const k of Object.keys(AGENTS)) job.agents[k]={status:'idle',progress:0};
const t0=Date.now();
const E={
 chat:(a,t)=>console.log(`[${((Date.now()-t0)/1000).toFixed(1)}s] ${a}: ${t}`),
 status:(a,s,p)=>console.log(`  · ${a} -> ${s} ${Math.round(p*100)}%`),
 system:(t)=>console.log(`== ${t}`),
 result:(o)=>{Object.assign(job.output,o);console.log('OUTPUT',JSON.stringify(o,null,1));},
};
runJob(job,E).then(r=>console.log('DONE in',r.seconds,'s')).catch(e=>{console.error('FAIL:',e.message);process.exitCode=1;});
