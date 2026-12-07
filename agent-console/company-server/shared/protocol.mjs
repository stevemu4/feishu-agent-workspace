export const VERSION = 1;
export const AGENTS = [
 {id:'consumer',name:'消费日报',machine:'daily',unit:'feishu-consumer-daily.service',port:8791},
 {id:'project',name:'项目管理',machine:'project',unit:'feishu-project-management.service',port:8792},
 {id:'contract',name:'合同审阅',machine:'contract',unit:'feishu-contract-review.service',port:8793},
 {id:'meeting',name:'会议纪要',machine:'meeting',unit:'feishu-meeting-minutes.service',port:8794},
];
export function fail(code,status=400){const e=new Error(code);e.code=code;e.status=status;throw e;}
export function validate(schema,value,path='input') {
 if(schema.enum&&!schema.enum.includes(value))fail('invalid_'+path);
 if(schema.type==='object'){
  if(!value||typeof value!=='object'||Array.isArray(value))fail('invalid_'+path);
  for(const k of schema.required||[])if(!Object.hasOwn(value,k))fail('missing_'+k);
  for(const [k,v] of Object.entries(value)){
   if(!Object.hasOwn(schema.properties||{},k))fail('unknown_'+k);
   validate(schema.properties[k],v,k);
  }
 } else if(schema.type==='string'){
  if(typeof value!=='string'||value.length>(schema.maxLength??4096)||value.length<(schema.minLength??0))fail('invalid_'+path);
  if(schema.pattern&&!new RegExp(schema.pattern).test(value))fail('invalid_'+path);
 } else if(schema.type==='boolean'&&typeof value!=='boolean')fail('invalid_'+path);
 else if(schema.type==='integer'&&(!Number.isSafeInteger(value)||value<(schema.minimum??0)||value>(schema.maximum??Number.MAX_SAFE_INTEGER)))fail('invalid_'+path);
 else if(schema.type==='array'){
  if(!Array.isArray(value)||value.length>(schema.maxItems??100))fail('invalid_'+path);
  value.forEach(v=>validate(schema.items,v,path));
 }
 return value;
}
export const field=(label,type='string',extra={})=>({label,type,...extra});
export function action(name,label,properties={},extra={}){
 return {name,label,preview:true,requiresConfirmation:true,description:'',schema:{type:'object',additionalProperties:false,properties:{preview:field('只预览，不发送','boolean'),confirm:field('确认','boolean'),...properties},required:['preview']},...extra};
}
export const day=(d=new Date())=>d.toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
export const yesterday=()=>day(new Date(Date.now()-86400000));
export const REQUEST_ID=/^[a-zA-Z0-9_-]{16,80}$/;
export const STATUS_SCHEMA={type:'object',required:['version','id','state','connection','headline','detail','observedAt'],properties:{version:{type:'integer',enum:[1]},id:{type:'string'},state:{type:'string',enum:['ok','run','warn','off']},connection:{type:'string'},headline:{type:'string'},detail:{type:'string'},observedAt:{type:'string'}}};
