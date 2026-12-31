/* Solo para desarrollo local: restablece la contraseña de un usuario.
   Uso: bun scripts/reset-password.ts <email-o-telefono> [nueva-contraseña]
   Se niega a correr si NODE_ENV=production. */
import { db } from '@/lib/db';
import { findUserByIdentifier, hashPassword } from '@/lib/server/auth';

if (process.env.NODE_ENV === 'production') {
  console.error('reset-password no corre en producción');
  process.exit(2);
}

const [identifier, newPassword = 'admin123'] = process.argv.slice(2);
if (!identifier) {
  console.error('Uso: bun scripts/reset-password.ts <email-o-telefono> [nueva-contraseña]');
  process.exit(1);
}

const user = await findUserByIdentifier(identifier);
if (!user) {
  console.error(`No existe un usuario con "${identifier}"`);
  await db.$disconnect();
  process.exit(1);
}

await db.user.update({
  where: { id: user.id },
  data: {
    passwordHash: await hashPassword(newPassword),
    mustChangePassword: false,
    active: true,
  },
});
console.log(`Contraseña de ${user.email ?? user.id} (${user.role}) restablecida a "${newPassword}"`);
await db.$disconnect();
