import { AuthSource } from '@appweaver/common';
import { oauth2FacebookConfig } from '../security-config';
import { UserInfo } from '@appweaver/data';
import { createOAuth2Plugin } from './create-oauth2-plugin';
import { fetchUserInfo, requireEmail, splitFullName } from './oauth2-util';

type FacebookUser = {
  id: string;
  name?: string;
  email?: string;
  picture?: { data?: { url?: string } };
};

export const oauth2Facebook = createOAuth2Plugin(AuthSource.OAuth2Facebook, {
  enabled: oauth2FacebookConfig.ENABLED,
  authorizationParams: oauth2FacebookConfig.AUTHORIZATION_PARAMS,
  clientId: oauth2FacebookConfig.CLIENT_ID,
  clientSecret: oauth2FacebookConfig.CLIENT_SECRET,
  scope: ['public_profile', 'email'],
  extractUserInfo: (accessToken) => fetchFacebookUser(accessToken)
});

export async function fetchFacebookUser(
  accessToken: string
): Promise<UserInfo> {
  const params = new URLSearchParams();
  params.append('fields', 'id,name,email,picture.width(512)');

  const data = await fetchUserInfo<FacebookUser>(
    'Facebook Graph',
    `${oauth2FacebookConfig.USER_INFO_URL}?${params}`,
    accessToken
  );

  return {
    id: data.id,
    email: requireEmail('Facebook', data.email),
    // The Graph API does not say whether it confirmed the address (an account may sign up with a phone number and add
    // an address later), so it is treated as unverified
    emailVerified: false,
    ...splitFullName(data.name),
    avatarUrl: data.picture?.data?.url
  };
}
