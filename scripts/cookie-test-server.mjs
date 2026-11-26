import http from 'node:http';
http.createServer((req, res) => {
  if (req.url && req.url.startsWith('/download/')) {
    const name = req.url.slice('/download/'.length) || 'file.bin';
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="' + name + '"',
    });
    res.end('litebox-download-test-payload');
    return;
  }
  const has = req.headers.cookie || '';
  console.log('[cookie-test] request', JSON.stringify(req.url), '| cookie:', JSON.stringify(has || '(none)'));
  res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': ['lb-session=session-' + Date.now() + '; Path=/', 'lb-persist=persist-' + Date.now() + '; Path=/; Max-Age=2592000'] });
  res.end('<html><body style="background:#222;color:#0f0;font-size:40px">COOKIE PAGE<br>' + String(has || 'no-cookie').replace(/[<>&]/g, '') + '</body></html>');
}).listen(11999, '127.0.0.1', () => console.log('[cookie-test] listening 127.0.0.1:11999'));
