import { randomBytes } from 'node:crypto';
import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const projectDirectory = fileURLToPath(new URL('../', import.meta.url));

// Only the public example is read. An existing private .env is never opened,
// rewritten or printed; flag=wx also protects against a concurrent first run.
export async function prepareLocalEnvironment(directory = projectDirectory) {
  const destination = path.join(directory, '.env');
  try {
    await access(destination);
    return { created: false };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const example = await readFile(path.join(directory, '.env.example'), 'utf8');
  const value = (name) => example.match(new RegExp(`^${name}=([^\\r\\n]*)$`, 'm'))?.[1]?.trim();
  const username = value('POSTGRES_USER');
  const database = value('POSTGRES_DB');
  const port = Number(value('POSTGRES_PORT'));
  if (
    !username ||
    !database ||
    !/^[a-z_][a-z0-9_]*$/i.test(username) ||
    !/^[a-z_][a-z0-9_]*$/i.test(database) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !/^POSTGRES_PASSWORD=.*$/m.test(example) ||
    !/^DATABASE_URL=.*$/m.test(example)
  ) {
    throw new Error('El archivo .env.example no define una configuración local compatible.');
  }

  const password = randomBytes(32).toString('hex');
  const connection = new URL(`postgresql://127.0.0.1:${port}/${database}`);
  connection.username = username;
  connection.password = password;
  const contents = example
    .replace(/^POSTGRES_PASSWORD=[^\r\n]*/m, `POSTGRES_PASSWORD=${password}`)
    .replace(/^DATABASE_URL=[^\r\n]*/m, `DATABASE_URL=${connection.href}`);

  try {
    await writeFile(destination, contents, { flag: 'wx', mode: 0o600 });
    return { created: true };
  } catch (error) {
    if (error.code === 'EEXIST') return { created: false };
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const result = await prepareLocalEnvironment();
    console.log(
      result.created
        ? '.env local creado con una contraseña PostgreSQL aleatoria y conexión consistente. No se muestran credenciales.'
        : '.env ya existe y se conserva sin cambios.',
    );
  } catch {
    console.error(
      'No se pudo preparar .env. Revisa el archivo .env.example y los permisos de esta carpeta.',
    );
    process.exitCode = 1;
  }
}
