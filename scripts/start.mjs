import { resolve } from 'node:path';
import { openWorkspace } from '../production/service/workspace.mjs';
import { localServer } from '../production/service/http.mjs';
const root = resolve(process.env.PARITY_HOME ?? '.local');
const workspace = await openWorkspace(root);
if (!(await workspace.home()).cases.length) {
  await workspace.create({ name: '馆藏冬季修订' });
}
const server = localServer(workspace);
server.listen(Number(process.env.PORT ?? 4026), '127.0.0.1', () => {
  console.log('ManifestParity http://127.0.0.1:' + server.address().port + ' | ' + root);
});
function stop() {
  server.close(() => workspace.close());
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
