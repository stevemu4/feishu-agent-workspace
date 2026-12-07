// Match explicit credits, not reporting prose such as “记者获悉” or “记者采访”.
const CREDIT_PATTERNS = [
  /(?:摄影记者|记者|摄影)\s*[:：]?\s*[\u4e00-\u9fff·]{2,8}(?:\s*[/／]\s*|\s+)(?:摄|图)(?:片)?(?=\s|$|[。，])/g,
  /[（(]\s*(?:记者|作者|摄影记者|摄影)\s*[:：]?\s*[\u4e00-\u9fff·]{2,8}(?:\s+[\u4e00-\u9fff·]{2,8})*\s*[）)]/g,
  /(?:^|\n)[ \t]*(?:记者|作者|摄影记者|摄影)\s*[:：]\s*[\u4e00-\u9fff·]{2,8}[ \t]*(?=\n|$)/g,
  /(?:^|\n)[ \t]*(?:记者|作者|摄影记者|摄影)[ \t]+[\u4e00-\u9fff·]{2,8}[ \t]*(?=\n|$)/g,
];

// Remove page furniture before assigning quote IDs. Keep the original article
// body unchanged so every retained sentence can still be checked against it.
export function cleanArticleText(value) {
  let text = String(value || '').replace(/\r/g, '');
  for (const pattern of CREDIT_PATTERNS) text = text.replace(pattern, '\n');
  // 财经网 flattens the repeated headline and publication controls into one line.
  text = text.replace(/^[\s\S]{0,4000}?本文来源于[^。！？]{0,100}?20\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s*打印\s*[|｜]?\s*字号\s*[:：]\s*/, '');
  text = text.replace(/^[\s\S]{0,2400}?新浪财经APP\s*缩小字体\s*放大字体[^。！？]{0,120}?QQ空间\s*/, '');
  // Sina syndication pages repeat their headline and menus before these controls.
  const sinaHeader = text.match(/^[\s\S]{0,2400}?语音播报\s*缩小字体\s*放大字体[^。！？]{0,120}?QQ空间\s*/);
  if (sinaHeader) text = text.slice(sinaHeader[0].length);
  const share = text.match(/^(?<prefix>[\s\S]{0,900}?)(?:分享到|分享至)\s*[:：]\s*/);
  if (share && /关于我们|首页|资讯|\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(share.groups.prefix)) text = text.slice(share[0].length);
  const metadata = text.match(/^[\s\S]{0,400}?来源\s*[:：][^。！？\n]{0,80}?20\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s*/);
  if (metadata) text = text.slice(metadata[0].length);
  text = text.replace(/^[\s\S]{0,2000}?20\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\s+来源[:：]\s*\S{1,40}\s+_?\d+_?\s+/, '');
  // Flattened Sohu pages include navigation, title, date and publisher before
  // this distinctive control. Do not strip arbitrary occurrences of “来源”.
  text = text.replace(/^[\s\S]{0,2400}?20\d{2}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+来源[:：][^。！？\n]{1,100}?链接复制成功\s*(?:发布于[:：]\s*[\u4e00-\u9fff]{2,10}(?:省|市|自治区)\s*)?/, '');
  text = text.replace(/^[\s\S]{0,2000}?如您有疑问或需要更多信息，可以联系我们\s+[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, '');
  text = text.replace(/^[\s\S]{0,2000}?使用“扫一扫”即可将网页分享至朋友圈。\s*/, '');
  text = text.replace(/^[\s\S]{0,1000}?【点击报名】\s*(?=出品\s*[/／])/, '');
  text = text.replace(/^.{1,200}?\s+新浪财经头条\s+\d{1,2}\.\d{1,2}\s+\d{2}:\d{2}\s+关注\s+来源[:：]\s*\S+\s+/, '');
  text = text.replace(/【点击报名】\s*/g, '\n')
    .replace(/(?:出品|撰文)\s*[/／]\s*[^\s。！？]{1,20}\s*/g, '\n');
  // Replacements are boundaries, never joins: retained quotes must remain
  // contiguous substrings of the untouched source body.
  text = text.replace(/打开网易新闻\s*查看精彩图片|_?展开全文_?|深入探索\s+阅读时政分析\s+订阅政务资讯\s+订阅电视会员/g, '\n');
  text = text.replace(/(?:◎\s*)?图源[:：]\s*[^\s。！？]{1,60}|摄影[/／]\s*[^\s。！？]{1,20}/g, '\n');
  text = text.replace(/(?:△\s*)?图片来源[:：]\s*[^\s。！？]{1,60}/g, '\n').replace(/(?:^|\s)#{1,6}\s+/g, '\n');
  text = text.replace(/返回搜狐，查看更多[\s\S]*$/, '');
  text = text.replace(/\s*(?:[（(]编辑[:：]|相关阅读\s*\*)[\s\S]*$/, '');
  text = text.replace(/\s*(?:更多粉丝福利扫描二维码关注|财经头条作者库)[\s\S]*$/, '');
  text = text.replace(/\s*(?:转载之前请先阅读|寻求报道或合作|上一篇\s*下一篇|24小时热榜|快速导航[:：]|Copyright\b)[\s\S]*$/i, '');
  text = text.replace(/(?:^|\n)\s*(?:上一篇|下一篇|相关推荐|相关阅读|版权声明|免责声明)\s*[:：]?[\s\S]*$/, '');
  text = text.replace(/\s+(?:相关新闻\s+加载中|消息来源[:：]|财经自媒体联盟)[\s\S]*$/, '');
  const lines = text.split('\n').map(line => line.trim()).filter(line => {
    if (!line) return false;
    if (/^(?:首页|登录|注册|关于我们|联系我们|分享到|分享至|返回顶部|扫码关注|责任编辑|编辑|来源|发布时间)\s*[:：].{0,160}$/.test(line)) return false;
    if (/^(?:(?:首页|资讯|快讯|数据|视频|专题|活动|关于我们|联系我们|登录|注册)[\s|｜]*){2,}$/.test(line)) return false;
    if (/^(?:分享到|分享至|返回顶部|扫码关注|点赞|收藏|评论|登录|注册)$/.test(line)) return false;
    if (/^[\s#>*-]*(?:20\d{2}[-/.]\d{1,2}[-/.]\d{1,2})\s+\d{1,2}:\d{2}(?::\d{2})?\s*$/.test(line)) return false;
    return true;
  });
  return lines.join('\n').trim();
}

export function hasPageFurniture(text) {
  if (CREDIT_PATTERNS.some(pattern => String(text).search(pattern) >= 0)) return true;
  if (/本文来源于|打印\s*[|｜]|字号\s*[:：]|文章来源\s*[:：]|当前位置\s*[:：]/.test(text)) return true;
  return /分享到|分享至|资讯快讯|关于我们|返回顶部|扫码关注|责任编辑|上一篇|下一篇|相关阅读|免责声明|版权声明|原文链接|（来源[:：]|新浪财经APP|语音播报|缩小字体|QQ空间|消息来源[:：]|财经自媒体联盟|打开网易新闻|查看精彩图片|链接复制成功|发布于[:：]|点击报名|(?:出品|撰文)\s*[/／]|联系我们|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|图片来源[:：]|#{2,6}\s|图源[:：]|摄影[/／]|返回搜狐|展开全文|阅读时政分析|微博认证|转发\(\d+\)评论\(\d+\)|AI帮你提炼|智能挖掘|请用户注意甄别/.test(text);
}

export function isPromotionalCopy(text) {
  return /爆款|热销|正式亮相|(?:温补|润养).{0,12}功效|重磅|盛大|超高人气|热销佳绩|人气爆棚|火爆出圈|备受追捧|全方位展现|美学世界|共生的零售空间|为顾客带来|捕捉到顾客|清甜独特|年轻化的产品定位|赋能|引领|成功升级/.test(text);
}

export function isPersonalPromotion(text) {
  return /我(?:将|要|已经)?(?:连喝|冲了|买爆|囤)|姐妹们.{0,12}(?:冲|快买)|一起来薅|闭眼入|不允许你不知道|创下.{0,30}新纪录|品牌狂欢|现象级|引爆消费|火爆的消费氛围|强劲的线上蓄水/.test(text);
}
