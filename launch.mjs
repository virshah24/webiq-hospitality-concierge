import { createServer } from './server.mjs';

const port = Number(process.env.PORT || 4317);
const server = createServer();
server.on('error', error => { console.error(`Server failed: ${error.message}`); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => {
  console.log(`Resort concierge: http://127.0.0.1:${port}`);
  console.log(process.env.WEBIQ_API_KEY ? 'WebIQ credential configured.' : 'WebIQ not connected. Run .\\start.ps1 to enter a key.');
});
