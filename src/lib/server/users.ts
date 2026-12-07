/* Usuarios: serialización sin hashes y normalización del teléfono de login */
import { phoneVariants } from '@/lib/server/auth';
import type { ClientKind, UserDTO, UserRole } from '@/lib/types';

export const userInclude = { client: { select: { id: true, name: true, kind: true } } } as const;

type UserRow = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  role: string;
  active: boolean;
  mustChangePassword: boolean;
  clientId: string | null;
  client: { id: string; name: string; kind: string } | null;
  createdAt: Date;
  updatedAt: Date;
};

export function toUserDTO(u: UserRow): UserDTO {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone,
    role: u.role as UserRole,
    active: u.active,
    mustChangePassword: u.mustChangePassword,
    clientId: u.clientId,
    client: u.client ? { id: u.client.id, name: u.client.name, kind: u.client.kind as ClientKind } : null,
    createdAt: u.createdAt.toISOString(),
    updatedAt: u.updatedAt.toISOString(),
  };
}

/** Teléfono de login normalizado a 10 dígitos (sin lada +52) */
export function normalizePhone(raw: string): string | null {
  const variants = phoneVariants(raw);
  return variants.length ? variants[variants.length - 1] : null;
}
