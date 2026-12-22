import { readFileSync } from 'fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, beforeEach, describe, it } from '@jest/globals';
import {
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  Timestamp,
  where,
} from 'firebase/firestore';

// Needs the Firestore emulator: run with `npm run test:rules`. Skipped in a plain `npm test`.
const describeWithEmulator = process.env['FIRESTORE_EMULATOR_HOST'] ? describe : describe.skip;

describeWithEmulator('firestore rules', () => {
  let testEnv: RulesTestEnvironment;

  const anon = () => testEnv.unauthenticatedContext().firestore();
  const user = (uid: string) => testEnv.authenticatedContext(uid).firestore();
  const admin = (verified = true) =>
    testEnv
      .authenticatedContext('admin', {
        email: 'someone@majorleaguehacking.com',
        email_verified: verified,
      })
      .firestore();

  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: 'rules-spec',
      firestore: { rules: readFileSync('firestore.rules', 'utf8') },
    });
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'sessions/1'), { title: 'Awesome Stuff' });
      await setDoc(doc(db, 'sessions/1/feedback/other'), {
        contentRating: 5,
        styleRating: 5,
        comment: '',
        userId: 'other',
      });
      await setDoc(doc(db, 'subscribers/aexamplecom'), {
        email: 'a@example.com',
        firstName: 'A',
        lastName: 'B',
      });
      await setDoc(doc(db, 'config/mailchimp'), { secret: 'x' });
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  it('denies collections without a rule', async () => {
    await assertFails(getDoc(doc(anon(), 'nope/1')));
    await assertFails(setDoc(doc(anon(), 'nope/1'), {}));
  });

  it('lets anyone read content but only verified MLH admins write it', async () => {
    await assertSucceeds(getDoc(doc(anon(), 'sessions/1')));
    await assertFails(setDoc(doc(anon(), 'sessions/2'), { title: 'x' }));
    await assertFails(setDoc(doc(user('u1'), 'sessions/2'), { title: 'x' }));
    await assertFails(setDoc(doc(admin(false), 'sessions/2'), { title: 'x' }));
    await assertSucceeds(setDoc(doc(admin(), 'sessions/2'), { title: 'x' }));
    await assertFails(getDoc(doc(anon(), 'config/mailchimp')));
    await assertFails(getDoc(doc(admin(false), 'config/mailchimp')));
    await assertSucceeds(getDoc(doc(admin(), 'config/mailchimp')));
  });

  it('accepts only well-formed subscriber forms and never lets the public read them', async () => {
    const valid = { email: 'new@example.com', firstName: '', lastName: '' };
    await assertSucceeds(setDoc(doc(anon(), 'subscribers/newexamplecom'), valid));
    // Resubmitting the same email is an update.
    await assertSucceeds(setDoc(doc(anon(), 'subscribers/newexamplecom'), valid));
    await assertFails(
      setDoc(doc(anon(), 'subscribers/aexamplecom'), { ...valid, email: 'evil@example.com' }),
    );
    await assertFails(setDoc(doc(anon(), 'subscribers/x'), { ...valid, email: 'nope' }));
    await assertFails(setDoc(doc(anon(), 'subscribers/x'), { ...valid, extra: 1 }));
    await assertFails(setDoc(doc(anon(), 'subscribers/x'), { email: 'x@example.com' }));
    await assertFails(
      setDoc(doc(anon(), 'subscribers/x'), { ...valid, firstName: 'a'.repeat(101) }),
    );
    await assertFails(getDoc(doc(anon(), 'subscribers/aexamplecom')));
    await assertFails(deleteDoc(doc(anon(), 'subscribers/aexamplecom')));
    await assertSucceeds(getDoc(doc(admin(), 'subscribers/aexamplecom')));
  });

  it('accepts only well-formed potential partner forms', async () => {
    const valid = { email: 'p@example.com', fullName: 'P', companyName: 'Co' };
    await assertSucceeds(setDoc(doc(anon(), 'potentialPartners/pexamplecom'), valid));
    await assertFails(setDoc(doc(anon(), 'potentialPartners/x'), { ...valid, extra: 1 }));
    await assertFails(getDoc(doc(anon(), 'potentialPartners/pexamplecom')));
  });

  it('validates push tokens', async () => {
    const valid = { value: true, updatedAt: Timestamp.now() };
    await assertSucceeds(setDoc(doc(anon(), 'notificationsSubscribers/t1'), valid));
    await assertSucceeds(getDoc(doc(anon(), 'notificationsSubscribers/t1')));
    await assertSucceeds(deleteDoc(doc(anon(), 'notificationsSubscribers/t1')));
    await assertFails(setDoc(doc(anon(), 'notificationsSubscribers/t2'), { ...valid, x: 1 }));
    await assertFails(getDocs(collectionGroup(anon(), 'notificationsSubscribers')));

    await assertSucceeds(setDoc(doc(user('u1'), 'notificationsUsers/u1'), { tokens: { t: true } }));
    await assertSucceeds(getDoc(doc(user('u1'), 'notificationsUsers/u1')));
    await assertFails(setDoc(doc(user('u1'), 'notificationsUsers/u1'), { tokens: 'nope' }));
    await assertFails(setDoc(doc(user('u1'), 'notificationsUsers/u2'), { tokens: {} }));
    await assertFails(getDoc(doc(anon(), 'notificationsUsers/u1')));
  });

  it('keeps saved sessions private to their owner', async () => {
    await assertSucceeds(setDoc(doc(user('u1'), 'featuredSessions/u1'), { '1': true }));
    await assertSucceeds(getDoc(doc(user('u1'), 'featuredSessions/u1')));
    await assertFails(getDoc(doc(user('u2'), 'featuredSessions/u1')));
    await assertFails(setDoc(doc(anon(), 'featuredSessions/u1'), { '1': true }));
  });

  it('validates session feedback and keeps it private to its author', async () => {
    const valid = { contentRating: 4, styleRating: 5, comment: 'ok', userId: 'u1' };
    const own = doc(user('u1'), 'sessions/1/feedback/u1');
    await assertSucceeds(setDoc(own, valid));
    await assertSucceeds(getDoc(own));
    await assertSucceeds(
      getDocs(query(collectionGroup(user('u1'), 'feedback'), where('userId', '==', 'u1'))),
    );
    await assertFails(setDoc(own, { ...valid, contentRating: 6 }));
    await assertFails(setDoc(own, { ...valid, comment: 'c'.repeat(257) }));
    await assertFails(setDoc(own, { ...valid, userId: 'other' }));
    await assertFails(setDoc(own, { ...valid, extra: 1 }));
    await assertFails(setDoc(doc(user('u1'), 'sessions/missing/feedback/u1'), valid));
    await assertFails(getDoc(doc(user('u1'), 'sessions/1/feedback/other')));
    await assertFails(setDoc(doc(user('u1'), 'sessions/1/feedback/other'), valid));
    await assertFails(getDocs(collectionGroup(user('u1'), 'feedback')));
    await assertSucceeds(deleteDoc(own));
  });
});
