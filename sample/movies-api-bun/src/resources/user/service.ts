import { AuthSource } from '@appweaver/common';
import { createAuthService } from '@appweaver/data';
import db from '@db/client';
import { Role } from '@/features/access/roles';

// Members sign up with GitHub or Google, or with a wallet, see the README
export default createAuthService({
  modelName: 'User',
  registrationData: async (source, email, password, data) => {
    const member = await db.role.findUniqueOrThrow({
      where: { name: Role.Member }
    });
    // A wallet has no name, only the address its placeholder email starts
    // with, shown as 0x12ab…89ef
    const name = email.split('@')[0];

    return {
      email,
      password: password ?? '',
      displayName:
        source === AuthSource.Wallet
          ? `${name.slice(0, 6)}…${name.slice(38, 42)}`
          : [data?.firstName, data?.lastName].filter(Boolean).join(' ') || name,
      roles: [{ id: member.id }]
    };
  },
  registrationFiles: (_, data) => ({ avatar: data?.avatarFile })
});
