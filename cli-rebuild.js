'use strict';
// يعيد بناء الكروت + التركيب لشغل قديم (بعد تعديل الرسم مثلاً)
const fs=require('fs'), path=require('path'), {spawnSync}=require('child_process');
const {assembleOnly}=require('./pipeline');
const id=process.argv[2];
const dir=path.join(__dirname,'jobs',id);
const {topic,scenes}=JSON.parse(fs.readFileSync(path.join(dir,'script','scenes.json'),'utf8'));
const spec={width:1080,height:1920,outDir:path.join(dir,'stills'),topic,
  scenes:scenes.map((s,i)=>({index:i+1,title:s.cardTitle,caption:s.kind==='fact'?'المصدر: ويكيبيديا':(s.kind==='hook'?'غرفة الأدوات':'من المصادر'),total:scenes.length,...(s.image?{image:s.image}:{}),...(s.credit?{credit:s.credit}:{})}))};
const sp=path.join(dir,'stills','spec-rebuild.json');
fs.writeFileSync(sp,JSON.stringify(spec,null,2));
const r=spawnSync('python3',[path.join(__dirname,'agents','render_stills.py'),sp],{encoding:'utf8'});
process.stdout.write(r.stdout||''); if(r.status!==0){console.error(r.stderr);process.exit(1);}
const job={id,topic,dir,status:'running',events:[],agents:{},output:{}};
const E={chat:(a,t)=>console.log(`${a}: ${t}`),status:()=>{},system:t=>console.log('== '+t),result:o=>console.log('OUT',JSON.stringify(o))};
assembleOnly(job,E).then(()=>console.log('REBUILD OK')).catch(e=>{console.error('FAIL',e.message);process.exit(1);});
