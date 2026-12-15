'use strict';

const { unescapeHtml } = require('./feed-parse');

/**
 * 留言板解析（msgbcanvas.html）。
 * 每条留言的正文容器是 div#commentContentDiv_<commentId>；作者在它前面最近一次
 * `class="username"` 里（内含 a[uin]），楼层/时间在 p.tit 的 .floor / .mode_post。
 * 由于整段 HTML 里既有渲染好的节点也有 <%=aItem%> 模板，解析时必须跳过含 `<%` 的片段。
 */
function parseBoard(html) {
  const out = [];
  const re = /id="commentContentDiv_(\d+)"[^>]*class="cont"[^>]*>([\s\S]*?)<\/div>/g;
  let m;
  while ((m = re.exec(html))) {
    const commentId = m[1];
    const cont = m[2];
    if (cont.includes('<%')) continue; // 模板片段

    const td = /<td[^>]*>([\s\S]*?)<\/td>/.exec(cont);
    const text = td ? unescapeHtml(td[1].replace(/<[^>]+>/g, '')).trim() : '';

    const head = html.slice(Math.max(0, m.index - 2500), m.index);
    const author = /class="username"[\s\S]{0,600}?<a\b[^>]*\buin="(\d+)"[^>]*>([^<]*)<\/a>/.exec(head);
    const nameOnly = /class="username"[\s\S]{0,600}?<\/span>\s*<span class="c_tx3 floor">/.exec(head);

    const block = head + cont;
    const floorM = /class="c_tx3 floor"[^>]*>\s*第(\d+)楼/.exec(block) || /第(\d+)楼/.exec(head);
    const timeM = /class="c_tx3 mode_post"[^>]*>\s*([0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?: [0-9]{1,2}:[0-9]{2})?)/.exec(block);

    out.push({
      commentId,
      author: author ? unescapeHtml(author[2]).trim() : (nameOnly ? '' : ''),
      authorUin: author ? author[1] : null,
      floor: floorM ? Number(floorM[1]) : null,
      atRaw: timeM ? timeM[1] : null,
      text,
      kind: 'message',
    });
  }
  const seen = new Set();
  return out.filter((x) => (seen.has(x.commentId) ? false : (seen.add(x.commentId), true)));
}

module.exports = { parseBoard };
