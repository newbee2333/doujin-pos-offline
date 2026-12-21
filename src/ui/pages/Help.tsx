import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import manualHtml from 'virtual:manual-html';

// 说明书和仓库 README 同源。只展示构建时生成的章节，搜索词不拼进 HTML。
const topics = manualHtml.split(/(?=<h2>)/).slice(1).map(html => ({
  title: html.match(/<h2>(.*?)<\/h2>/)?.[1] ?? '',
  content: html.replace(/<[^>]+>|\s/g, '').toLowerCase(),
  html
}));

const aliases: Record<string, string> = {
  换机: '换设备', 挂单: '挂起', 无料: '赠品', 退货: '退款',
  收错钱: '误记', 扫码: '收款码', 二维码: '收款码', 免密: '验证密码',
  丢单: '关掉了页面', 对账: '核对现金', 取货码: '取货号'
};

export default function HelpPage() {
  const navigate = useNavigate();
  const start = useRef<HTMLDivElement>(null);
  const [topic, setTopic] = useState('');
  const [query, setQuery] = useState('');
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const results = topics.filter(section => (!topic || section.title === topic) &&
    terms.every(term => section.content.includes(term) || (aliases[term] && section.content.includes(aliases[term]))));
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
        <input aria-label="搜索说明书" type="search" value={query} placeholder="搜找零、挂单、换设备…"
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
      {results.map(section => <section key={section.title} dangerouslySetInnerHTML={{ __html: section.html }} />)}
    </div>
  );
}
