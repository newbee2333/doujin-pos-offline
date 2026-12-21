import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import manualHtml from 'virtual:manual-html';

// 说明书和仓库 README 同源。只展示构建时生成的章节，搜索词不拼进 HTML。
function normalize(text: string) {
  return text.normalize('NFKC').replace(/<[^>]+>|[「」\s]/g, '').toLowerCase();
}

const topics = manualHtml.split(/(?=<h2>)/).slice(1).map(html => ({
  title: html.match(/<h2>(.*?)<\/h2>/)?.[1] ?? '',
  headings: Array.from(html.matchAll(/<h3>(.*?)<\/h3>/g), match => normalize(match[1])),
  content: normalize(html),
  html: html.replace(/「[^<>「」]{1,12}」/g, '<span class="manual-label">$&</span>')
}));

const aliases = new Map(Object.entries({
  换机: '换设备', 换手机: '换设备', 换平板: '换设备', 迁移: '换设备', 导入: '恢复',
  无料: '赠品', 套组: '套装', 拿货: '配货', 缺货: '补货', 补库存: '补货',
  挂单: '挂起', 丢单: '关掉了页面', 找不到订单: '关掉了页面', 取货码: '取货号',
  退货: '退款', 收错钱: '误记', 收错了: '误记', 对账: '核对现金', 算账: '核对现金',
  扫码: '收款码', 二维码: '收款码', 免密: '验证密码', 密码忘了: '忘记密码',
  没网: '离线', 断网: '离线', 网络不好: '离线', 打不开: '打不开页面'
}));

// 相关主题优先于正文里顺带提到这个词的章节，多个关键词要在同一章找到。
function relevance(section: typeof topics[number], terms: string[]) {
  let score = 0;
  for (const term of terms) {
    const words = [term, aliases.get(term) ?? term];
    if (words.some(word => section.title.includes(word))) score += 3;
    else if (words.some(word => section.headings.some(heading => heading.includes(word)))) score += 2;
    else if (words.some(word => section.content.includes(word))) score += 1;
    else return -1;
  }
  return score;
}

export default function HelpPage() {
  const navigate = useNavigate();
  const start = useRef<HTMLDivElement>(null);
  const [topic, setTopic] = useState('');
  const [query, setQuery] = useState('');
  const terms = query.trim().split(/\s+/).map(word => normalize(word).replace(/怎么办[?？]?$|[?？]$/, '')).filter(Boolean);
  const results = topics
    .filter(section => !topic || section.title === topic)
    .map(section => ({ section, score: relevance(section, terms) }))
    .filter(hit => hit.score >= 0)
    .sort((a, b) => b.score - a.score);
  function search(text: string, title = '') {
    setTopic(title);
    setQuery(text);
    if (start.current && start.current.getBoundingClientRect().top < 0) {
      start.current.scrollIntoView({ block: 'start' });
    }
  }

  return (
    <div className="page manual" ref={start}>
      <div className="row">
        <button className="small ghost" onClick={() => {
          if (window.history.state?.idx > 0) navigate(-1);
          else navigate('/', { replace: true });
        }}>返回</button>
        <h1>使用说明书</h1>
      </div>
      <div className="manual-search" role="search">
        <input aria-label="搜索说明书" type="search" value={query} placeholder="试试「挂单」或「换设备」"
          onChange={e => search(e.target.value)} />
        <select aria-label="按主题查看" value={topic} onChange={e => search('', e.target.value)}>
          <option value="">全部主题</option>
          {topics.map(section => <option key={section.title} value={section.title}>{section.title}</option>)}
        </select>
      </div>
      {!!terms.length && <div className="row manual-results">
        <span role="status" className="muted small">{results.length ? `找到 ${results.length} 个相关主题` : '没有找到相关主题，试试更短的关键词。'}</span>
        <button className="small" onClick={() => search('')}>清空搜索</button>
      </div>}
      {results.map(({ section }) => <section key={section.title} dangerouslySetInnerHTML={{ __html: section.html }} />)}
    </div>
  );
}
