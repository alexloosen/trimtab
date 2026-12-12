import { Installation } from '@trimtab/db';
import { loadInstallationConfig } from './config.ts';
import { bindingOf, SecretBox } from './settings/secret-box.ts';

const oldKey = process.env.TRIMTAB_SECRET_KEY;
const newKey = process.env.TRIMTAB_NEW_SECRET_KEY;
if (!oldKey || !newKey || oldKey === newKey) throw new Error('Provide distinct current and new settings keys through the environment');
const current = new SecretBox(Buffer.from(oldKey, 'base64'));
const next = new SecretBox(Buffer.from(newKey, 'base64'));
const installation = new Installation(loadInstallationConfig().databaseUrl);
try {
  await installation.acquireOwnership(() => process.exit(1));
  const count = await installation.rotateSettings((tenant, key, bytes) => {
    const binding = bindingOf(tenant, key);
    const plain = current.decrypt(bytes, binding);
    const encrypted = next.encrypt(plain, binding);
    if (next.decrypt(encrypted, binding) !== plain) throw new Error('Settings verification failed');
    return encrypted;
  });
  console.log(`Re-encrypted ${count} settings. Configure the new key before restarting.`);
} finally {
  await installation.end();
}
