// Word data audit: node tests/words_audit.js [index.html]. Checks formats, translations, duplicates, guess matching and lists.
// Known harmless homonyms (sloth/laziness, avocado/lawyer, pomegranate/Rome) are allowed. Exit code 1 on any other error.
const fs=require('fs'),vm=require('vm');
const file=process.argv[2]||'index.html';
const lines=fs.readFileSync(file,'utf8').split('\n');
const start=lines.findIndex(l=>l.startsWith('const RAW'));
let end=lines.findIndex((l,i)=>i>start&&l.startsWith('const listWords'));
const code=lines.slice(start,end).join('\n').replace(/^const /gm,'var ');
const fold=s=>String(s).normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim().replace(/[.!?]+$/,"").replace(/^(a|an|the)\s+/,"").replace(/\s+/g," ");
const squash=x=>x.replace(/[\s\-\u2010-\u2015]+/g,"");
function sameWord(g,ans){const a=fold(g),b=fold(ans);if(!a||!b)return false;if(squash(a)===squash(b))return true;const forms=x=>{const o=[x];if(x.length>3&&x.endsWith("s"))o.push(x.slice(0,-1));if(x.length>4&&x.endsWith("es"))o.push(x.slice(0,-2));return o};const fb=forms(b);return forms(a).some(f=>f.length>=3&&fb.includes(f));}
const ctx={};vm.createContext(ctx);vm.runInContext(code,ctx);
const {RAW,ES_RAW,FR_RAW,WORDS,LIST_DEFS,ES,FR}=ctx;
const issues=[];const add=(sev,msg)=>issues.push(sev+' '+msg);
// raw line format
RAW.trim().split('\n').forEach((l,i)=>{const p=l.split('|');
  if(p.length!==4)add('ERROR',`RAW line ${i+1} has ${p.length} fields: ${l}`);
  else{ if(!(+p[2]>0)||!(+p[3]>0))add('ERROR',`bad value: ${l}`);
    if(p[0]!==p[0].trim()||p[1]!==p[1].trim())add('WARN',`whitespace: ${l}`);
    if(+p[2]<5||+p[2]>30||+p[3]<5||+p[3]>30)add('WARN',`value out of 5-30: ${l}`);
    if(Math.abs(+p[2]-+p[3])>5)add('WARN',`en/pt values differ by >5: ${l}`);}});
const en=WORDS.map(w=>w.en);
const dupe=(arr,name)=>{const m={};arr.forEach(x=>{const k=fold(x);(m[k]=m[k]||[]).push(x)});Object.entries(m).filter(([k,v])=>v.length>1).forEach(([k,v])=>add('ERROR',`duplicate ${name}: ${v.join(' / ')}`))};
dupe(en,'en');dupe(WORDS.map(w=>w.pt),'pt');
// translation files
const esLines=ES_RAW.trim().split('\n').map(l=>l.split('|')),frLines=FR_RAW.trim().split('\n').map(l=>l.split('|'));
[['ES',esLines],['FR',frLines]].forEach(([n,ls])=>{const seen=new Set();ls.forEach(p=>{if(p.length!==2||!p[1])add('ERROR',`${n} bad line: ${p.join('|')}`);if(seen.has(p[0]))add('ERROR',`${n} duplicate key ${p[0]}`);seen.add(p[0]);if(!en.includes(p[0]))add('ERROR',`${n} key not in RAW (orphan): ${p[0]}`);if(p[1]&&p[1]!==p[1].trim())add('WARN',`${n} whitespace: ${p[0]}`)})});
const untransl=(L,key)=>WORDS.filter(w=>!(key in w._)).length;
const missES=WORDS.filter(w=>!ES[w.en]).map(w=>w.en),missFR=WORDS.filter(w=>!FR[w.en]).map(w=>w.en);
if(missES.length)add('ERROR',`${missES.length} words missing Spanish (fall back to English): ${missES.join(', ')}`);
if(missFR.length)add('ERROR',`${missFR.length} words missing French (fall back to English): ${missFR.join(', ')}`);
// translation identical to English (cognates ok but list)
const same=(f)=>WORDS.filter(w=>fold(w[f])===fold(w.en)).map(w=>w.en);
const info={pt_same:same('pt'),es_same:same('es'),fr_same:same('fr')};
// cross-word collisions within each language: guessing word A also accepted as word B
for(const L of ['en','pt','es','fr']){for(let i=0;i<WORDS.length;i++)for(let j=i+1;j<WORDS.length;j++){const a=WORDS[i][L],b=WORDS[j][L];if(fold(a)===fold(b))add('ERROR',`${L} same text for different words: ${WORDS[i].en} & ${WORDS[j].en} -> "${a}"`);else if(sameWord(a,b)||sameWord(b,a))add('WARN',`${L} near-collision (plural/hyphen): "${a}" vs "${b}"`)}}
// self-guess test
let selfFail=0;WORDS.forEach(w=>['en','pt','es','fr'].forEach(L=>{const t=w[L];[t,t.toUpperCase(),t.toLowerCase(),' '+t+' ',t+'!',t.replace(/ /g,'-'),t.replace(/ /g,'')].forEach(v=>{if(!sameWord(v,t)){selfFail++;add('ERROR',`self-guess fails ${L}: "${v}" vs "${t}"`)}})}));
// accent-less guess
WORDS.forEach(w=>['pt','es','fr'].forEach(L=>{const t=w[L];const na=t.normalize("NFD").replace(/[\u0300-\u036f]/g,"");if(!sameWord(na,t))add('ERROR',`accentless guess fails ${L}: ${t}`)}));
// lists
LIST_DEFS.forEach(d=>{if(d.en){[...d.en].forEach(x=>{if(!en.includes(x))add('ERROR',`list ${d.key} references unknown word: ${x}`)});const inl=[...d.en];const dups=inl.length-new Set(inl).size;}});
const inAnyList=new Set();LIST_DEFS.forEach(d=>d.en&&d.en.forEach(x=>inAnyList.add(x)));
const noList=en.filter(x=>!inAnyList.has(x));
// text hygiene
WORDS.forEach(w=>['en','pt','es','fr'].forEach(L=>{const t=w[L];if(/[|`\\"<>]|\s{2,}|^\s|\s$/.test(t))add('ERROR',`odd chars in ${L}: ${t}`);if(/[A-Z]/.test(t.slice(1))&&L!=='en'&&!/^[A-Z]/.test(t))add('WARN',`casing ${L}: ${t}`);if(t.length>24)add('WARN',`long word ${L}: ${t}`)}));
// weight stats
const sum=LIST_DEFS.filter(d=>d.en).map(d=>`${d.key}:${d.en.size}`).join(' ');
console.log('total words',WORDS.length,'| lists',sum,'| not in any specific list (General only):',noList.length);
const bySev={ERROR:[],WARN:[]};issues.forEach(i=>bySev[i.split(' ')[0]].push(i));
console.log('ERRORS',bySev.ERROR.length,'WARNINGS',bySev.WARN.length);
const KNOWN=['preguiça','romã','avocat'];
bySev.ERROR=bySev.ERROR.filter(e=>!KNOWN.some(k=>e.includes(k)));
bySev.ERROR.slice(0,80).forEach(x=>console.log(x));bySev.WARN.slice(0,80).forEach(x=>console.log(x));
process.exitCode=bySev.ERROR.length?1:0;
console.log('identical-to-English counts: pt',info.pt_same.length,'es',info.es_same.length,'fr',info.fr_same.length);
