// The owner as the header on their own tools pages shows them (views/nav.js ownerHeader): every owner page's loader
// asks for it. With it come the two things a signed-in browser signs in the background when they need it: the owner's
// profile (owner.js profileToSign) and their birthday say-so (birthdays.js).
import { birthdayToSign } from "../posts/birthdays.js";
import { profilePictures, profileToSign } from "./owner.js";

/**
 * The owner as the header on their own tools pages shows them: name and picture.
 * @param {D1Database} db @param {{ name: string }} owner
 */
export async function headerMe(db, owner) {
  const [pictures, signProfile, signBirthday] = await Promise.all([profilePictures(db), profileToSign(db, owner), birthdayToSign(db, { renew: true })]);
  const picture = pictures.profile;
  // signProfile: the owner's profile for this browser to sign in the background, when it needs signing (keyroutes.js); and
  // signBirthday, their birthday say-so, likewise (birthdays.js).
  return { name: owner.name, picture: picture ? `/files/${picture.thumb_hash ?? picture.hash}` : null, signProfile, signBirthday };
}
