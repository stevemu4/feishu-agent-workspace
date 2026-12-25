import {createHash} from 'node:crypto';

const shortHash = id => createHash('sha256').update(id).digest('hex').slice(0,10);
const time = v => Number.isSafeInteger(v) && v>0 && v<=8640000000000000 ? v : null;
const name = v => typeof v==='string' && !/https?:\/\/|[\r\n]/i.test(v) ? v.trim().slice(0,60) : '';
function newest(rows) {
  return rows.sort((a,b)=>(b.at??0)-(a.at??0)).slice(0,6);
}

export function dailyAlerts(entries) {
  const normalized=entries.map(([id,job])=>{
    const [kind,date]=id.split(':');
    return [id,{kind,date,...job}];
  });
  const failed=normalized.filter(([_,j])=>j.kind==='daily' && (j.missed || j.deliveryBlocked || ['needs_review','delivery_uncertain'].includes(j.status) || (j.status==='expired'&&j.sendingAt) || (!['sent','expired','not_received'].includes(j.status) && j.attempts>=3)));
  const alerts=failed.map(([id,j])=>{
    let reason='daily_retry';
    if(j.status==='needs_review'||j.status==='delivery_uncertain'||j.sendingAt) reason='daily_uncertain';
    else if(j.error?.stage==='delivery'||j.status==='sending') reason='daily_send';
    else if(j.error?.stage==='generation'||j.status==='generating') reason='daily_generate';
    const date=/^\d{4}-\d{2}-\d{2}$/.test(j.date)?j.date+' ':'';
    return {label:date+'消费日报',ref:shortHash(id),at:time(j.updatedAt),reason};
  });
  return {count:failed.length,alerts:newest(alerts)};
}

export function contractAlerts(jobs) {
  return newest(jobs.filter(j=>['needs_review','failed'].includes(j.status)||j.archive?.degraded===true||['failed_notified','failure','unparsed'].includes(j.outcome)).map(j=>{
    const steps=j.steps??{};
    let reason='contract_failed';
    if(j.archive?.degraded===true)reason='contract_degraded';
    else if(j.outcome==='unparsed')reason='contract_unparsed';
    else if(j.outcome==='failed_notified')reason='contract_notified';
    else if(j.status==='needs_review') {
      if(steps.record && !steps.record.done) reason='contract_record';
      else if(steps.card && !steps.card.done) reason='contract_receipt';
      else reason='contract_check';
    }
    const target=steps.target?.value;
    const title=steps.extracted?.value?.title;
    const displayTitle=title && ![target?.doc?.documentId,target?.link?.token,target?.doc?.token].includes(title)?name(title):'';
    const label=displayTitle||name(target?.fileName)||'合同审阅任务';
    return {label,ref:typeof j.id==='string'?shortHash(j.id):'',at:time(j.updatedAt),reason};
  }));
}

const meetingErrors=[
 [/私聊发送目标校验失败/,'meeting_target'],[/目标群已停用/,'meeting_disabled'],
 [/操作权限已取消/,'meeting_actor'],[/妙记文字导出权限不足/,'meeting_export'],[/权限不足|访问授权/,'meeting_access'],
 [/绑定.*变化/,'meeting_binding'],[/群成员已变化/,'meeting_members'],
 [/转写|未就绪/,'meeting_transcript'],[/不存在或已删除/,'meeting_source'],
 [/过长|过大|块数过多/,'meeting_size'],[/发生修改/,'meeting_changed'],
];
export function meetingAlerts(rows) {
  return newest(rows.filter(j=>['uncertain','failed'].includes(j.status)).map(j=>{
    const reason=j.status==='uncertain'?'meeting_uncertain':meetingErrors.find(([pattern])=>pattern.test(j.error??''))?.[1]??'meeting_failed';
    const ref=typeof j.id==='string' ? (/^[0-9a-f]{8}-/i.test(j.id)?j.id.slice(0,8).toLowerCase():shortHash(j.id)) : '';
    const label=(j.privateReply?'私聊':'群内')+(j.ref?.kind==='minutes'?'妙记':'纪要')+'任务';
    return {label,ref,at:time(j.createdAt),reason};
  }));
}
