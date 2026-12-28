// Treat topics as metadata. Never stitch the text on either side of a topic
// together, as that could change the meaning or omit a qualifier.
const topic = /[#＃][^#＃\s。！？](?:[^#＃\n。！？]{0,98}[^#＃\s。！？])?[#＃]|[#＃][\p{L}\p{N}_·-]+/gu;
export function withoutTopics(text) {
  return text.replace(topic, ' ');
}
export function trimTopicEdges(text) {
  const matches = [...text.matchAll(topic)];
  if (!matches.length) return text;
  const hasWords = value => /[\p{L}\p{N}]/u.test(value);
  let start = 0, end = text.length;
  for (const match of matches) {
    if (hasWords(text.slice(start, match.index))) break;
    start = match.index + match[0].length;
  }
  for (const match of matches.reverse()) {
    if (match.index < start || hasWords(text.slice(match.index + match[0].length, end))) break;
    end = match.index;
  }
  const span = text.slice(start,end).trim();
  return hasWords(span) ? span : '';
}

const launch = /推出|上新|上架|开售|发售|上市|上线|首发|首售|开卖|回归|返场|重返菜单|恢复供应|试销|试卖|发布新品|新品发布/;
const nonLaunch = /(?:未|没有|否认|取消|暂停|推迟|延期|传闻|据传|疑似|或将).{0,7}(?:推出|上新|上架|开售|发售|上市|上线|回归|返场|首发|试销)|(?:福利|活动|抽奖|优惠券|预告|视频|海报|话题|投票|挑战|直播|折扣|优惠)(?:已|正式|同步|全新)?(?:上线|上新|推出|发布)|(?:推出|上线|上架).{0,6}(?:优惠券|优惠活动|抽奖活动)|[?？]|猜一猜/;
const generic = /^(?:(?:一|两|多|数|\d+)款|全新|全系|限定|季节|新品|新款|新口味|新|系列|产品|现制|门店|饮品|茶饮|奶茶|果茶|饮料|咖啡|零食|商品|口味|上市|上新|上架|上线|推出|回归|返场|全国|部分)+$/;

// For new editor output require a name copied from the retained evidence.
// Older, rendered reports have no structured productName field.
export function newsProblem(fact, action, brand, productName) {
  if (withoutTopics(fact) !== fact) return '短摘录含话题标签，请改选独立原文事实';
  const text = fact.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]/gu,'').trim();
  if (!/[\p{L}\p{N}]/u.test(text.replaceAll(brand,''))) return '短摘录缺少事实内容';
  if (action !== '新品上新' && action !== '新品回归') return '';
  if (action === '新品回归' && !/回归|返场|重新上架/.test(text)) return '短摘录缺少回归事实';
  if (productName !== undefined) {
    const name = typeof productName === 'string' ? productName.trim() : '';
    const specific = name.replaceAll(brand,'').replace(/[「」“”『』【】《》\s]/g,'');
    if (!fact.includes(name) || !/[\p{L}][\p{L}\p{N}·-]/u.test(name) || name.length>50 ||
        generic.test(specific) || brand.includes(name) || !specific ||
        /[，。！？；#＃]|仅限|门店|售价|试销|推出|上新|上市|开售|发售|回归|返场|抽奖|活动|优惠|福利/.test(name)) {
      return '短摘录必须包含明确的原文产品名，不能用品牌、品类或活动名代替';
    }
  }
  // A giveaway or a pre-existing sale cannot establish this product's launch.
  const clauses = text.split(/[，,。；;！]/);
  if (!clauses.some((part, i) => {
    if (!launch.test(part) || nonLaunch.test(part)) return false;
    return !productName || part.includes(productName.trim()) ||
      clauses[i-1]?.includes(productName.trim()) || clauses[i+1]?.includes(productName.trim());
  })) return '短摘录缺少明确的上新、开售或回归事实';
  return '';
}
