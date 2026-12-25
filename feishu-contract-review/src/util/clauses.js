// Literal checks over extracted text. No external lookup, no inferred legal conclusion.
const topics = [
  ['价款与支付',/付款|支付|价款|结算|报酬/],
  ['期限与履行',/期限|生效|有效期|履行|交付/],
  ['验收',/验收|质量标准/],
  ['违约责任',/违约|赔偿|损害责任/],
  ['解除与终止',/解除|终止/],
  ['争议解决',/争议|仲裁|管辖|诉讼/]
];
const flags = [
  ['续约与退出期限',/自动续[签约期]|自动延长|默认续约/],
  ['排他范围',/独家|排他|不得与第三方/],
  ['责任上限',/无限责任|全部损失|一切损失|不设上限|全额赔偿/],
  ['单方变更',/单方(?:面)?(?:有权|决定|变更|调整|修改|解除)/],
  ['验收时限',/视为(?:已)?验收|视为(?:已)?同意/],
  ['使用权期限',/永久授权|不可撤销|无偿转让/]
];
export function clauseScan(text) {
  const absent=topics.filter(([,re])=>!re.test(text)).map(([label])=>label);
  const hits=[];
  for(const [label,re] of flags) {
    const m=re.exec(text);
    if(!m)continue;
    const start=Math.max(0,m.index-12);
    const quote=text.slice(start,m.index+m[0].length+22).replace(/\s+/gu,' ');
    hits.push(label+' · 字符 '+(m.index+1)+'「'+quote+'」');
  }
  return ['条款核对（按提取文本检索，含否定句，须结合上下文）',
    ...hits, ...(absent.length?['未检出相关关键词，待核对 · '+absent.join('、')]:[]),
    '仅供人工复核，未判断条款效力或完整性。'].join('\n');
}
function split(text){
  return text.normalize('NFC').replace(/\r\n?/g,'\n').split(/[\n。；]+/u).map(s=>s.trim()).filter(Boolean);
}
function unmatched(a,b) {
  const counts=new Map();
  for(const line of b)counts.set(line,(counts.get(line)||0)+1);
  return a.filter(line=>{
    if(!counts.get(line))return true;
    counts.set(line,counts.get(line)-1);return false;
  });
}
function sample(lines){
  if(!lines.length)return '无';
  const ranked=lines.map((line,i)=>({line,i,priority:/\d|付款|违约|责任|期限|授权|解除|赔偿|独家|续约/.test(line)?0:1}));
  return ranked.sort((a,b)=>a.priority-b.priority||a.i-b.i).slice(0,6)
    .map(({line})=>'• '+[...line].slice(0,155).join('')+(line.length>155?'…':'')).join('\n');
}
export function compareVersions(oldDoc,newDoc) {
  const a=split(oldDoc.content),b=split(newDoc.content);
  if(!a.length||!b.length)throw Error('empty');
  const removed=unmatched(a,b),added=unmatched(b,a);
  return ['旧版 · '+oldDoc.title.slice(0,120),'新版 · '+newDoc.title.slice(0,120),
    '旧版独有 '+removed.length+' 段',sample(removed),'新版独有 '+added.length+' 段',sample(added),
    ...(!added.length&&!removed.length && a.join('\n')!==b.join('\n')?['段落顺序发生变化。']:[]),
    '按提取文本分句比较，改写会同时计入两侧。优先列出金额和关键条款，每侧最多展示 6 段，长句截取前 155 字。图片、版式与分句标点需另查原件。'].join('\n');
}
