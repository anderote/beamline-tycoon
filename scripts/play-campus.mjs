// Preview the built game without touching the stable game on port 8000.
import { createServer } from 'node:net';
import { once } from 'node:events';
import { preview } from 'vite';

const host = '127.0.0.1';
const reservation = createServer().listen(0, host);
await once(reservation, 'listening');
const { port } = reservation.address();
reservation.close();
await once(reservation, 'close');

const server = await preview({ preview: { host, port, strictPort: true } });
server.printUrls();
console.log('Choose New Game → University Laboratory. Ctrl+C stops this preview.');
console.log('Browser saves are local to this port. Keep the preview running to resume here.');
function stop() {
  server.httpServer.close();
  server.httpServer.closeAllConnections();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
