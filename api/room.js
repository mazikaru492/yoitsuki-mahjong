import { dispatch } from '../server/rooms.mjs';

const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers });

export default {
  async fetch(request) {
    if (request.method !== 'POST') return json({ error: 'POSTを使用してください。' }, 405);
    let body;
    try {
      const input = await request.text();
      if (input.length > 2048) return json({ error: 'リクエストが長すぎます。' }, 413);
      body = JSON.parse(input);
    } catch {
      return json({ error: 'リクエストを確認してください。' }, 400);
    }
    try {
      return json(await dispatch(body));
    } catch (error) {
      if (error.status) return json({ error: error.message }, error.status);
      console.error('Room handler failed:', error.name, error.code || '');
      return json({ error: '卓に接続できません。少し待ってからお試しください。' }, 503);
    }
  },
};
