import {
  AdminCreateUserCommand, CognitoIdentityProviderClient, ListUsersCommand, UnsupportedUserStateException, UserNotFoundException,
  UsernameExistsException, type UserType,
} from '@aws-sdk/client-cognito-identity-provider';
import { UserError } from '../service.ts';

/** A person who can sign in to the web app. Everyone in the user pool can. */
export interface Person {
  email: string;
  status: 'invited' | 'active' | 'other';
  createdAt?: string;
}

/** Who can sign in, and inviting someone new. Cognito sends the invite email with a temporary password. */
export interface People {
  list(): Promise<Person[]>;
  invite(email: string): Promise<Person>;
  resend(email: string): Promise<Person>;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function checkEmail(raw: unknown): string {
  const email = String(raw ?? '').trim().toLowerCase();
  if (!EMAIL.test(email)) throw new UserError('That is not an email address.');
  return email;
}

const toPerson = (u: UserType): Person => ({
  email: u.Attributes?.find((a) => a.Name === 'email')?.Value ?? u.Username ?? '',
  status: u.UserStatus === 'CONFIRMED' ? 'active' : u.UserStatus === 'FORCE_CHANGE_PASSWORD' ? 'invited' : 'other',
  createdAt: u.UserCreateDate?.toISOString(),
});

export class CognitoPeople implements People {
  constructor(private readonly userPoolId: string, private readonly client = new CognitoIdentityProviderClient({})) {}

  static fromEnv() {
    const id = process.env.USER_POOL_ID;
    if (!id) throw new Error('USER_POOL_ID is not set');
    return new CognitoPeople(id);
  }

  async list() {
    const out: Person[] = [];
    let token: string | undefined;
    do {
      const r = await this.client.send(new ListUsersCommand({ UserPoolId: this.userPoolId, PaginationToken: token }));
      out.push(...(r.Users ?? []).map(toPerson));
      token = r.PaginationToken;
    } while (token);
    return out.sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
  }

  async invite(email: string) {
    try {
      const r = await this.client.send(new AdminCreateUserCommand({
        UserPoolId: this.userPoolId,
        Username: email,
        UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }],
        DesiredDeliveryMediums: ['EMAIL'],
      }));
      return toPerson(r.User!);
    } catch (e) {
      if (e instanceof UsernameExistsException) throw new UserError(`${email} can already sign in.`);
      throw e;
    }
  }

  /** Sends the invite again with a fresh temporary password. Only for people who have not signed in yet. */
  async resend(email: string) {
    try {
      const r = await this.client.send(new AdminCreateUserCommand({
        UserPoolId: this.userPoolId, Username: email, MessageAction: 'RESEND', DesiredDeliveryMediums: ['EMAIL'],
      }));
      return toPerson(r.User!);
    } catch (e) {
      if (e instanceof UserNotFoundException) throw new UserError(`${email} is not invited.`);
      if (e instanceof UnsupportedUserStateException) throw new UserError(`${email} has already signed in.`);
      throw e;
    }
  }
}

/** In-memory people, for tests and local runs. */
export class MemoryPeople implements People {
  readonly people: Person[] = [{ email: 'simon@example.com', status: 'active', createdAt: '2026-11-28T10:00:00.000Z' }];
  async list() { return [...this.people]; }
  async invite(email: string) {
    if (this.people.some((p) => p.email === email)) throw new UserError(`${email} can already sign in.`);
    const p: Person = { email, status: 'invited', createdAt: new Date().toISOString() };
    this.people.push(p);
    return p;
  }
  async resend(email: string) {
    const p = this.people.find((x) => x.email === email);
    if (!p) throw new UserError(`${email} is not invited.`);
    if (p.status !== 'invited') throw new UserError(`${email} has already signed in.`);
    return p;
  }
}
