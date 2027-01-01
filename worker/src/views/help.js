// Help (/help on every site: views/home.js helpPage; /help/ on afterwrd.app: central/site.js), the same words in both,
// from here: getting started, how to do each thing, how afterwrd works, staying safe (docs/safety-plan.md 3.5: where to turn when something's wrong that afterwrd
// can't put right), and what to do when something isn't working.
// Each organisation's name, link and what it does were checked against its own website on 25 November 2026. Check them
// again there before changing any, and change the date here. (No police numbers or links: people know how to reach the police.)
import { html } from "./html.js";

/**
 * The page's words, after its heading: the same on a site and on afterwrd.app. `version`: the site's, to say in
 * "Something not working?" (afterwrd.app's own pages say theirs in their footer).
 */
export const helpBody = ({ version = null, details = null } = {}) => html`<nav class="contents" aria-label="On this page">
  <a href="#start">Getting started</a> · <a href="#friends">Making friends</a> · <a href="#howto">How do I…?</a> · <a href="#how">How afterwrd works</a> ·
  <a href="#site">Looking after your site</a> · <a href="#safe">Staying safe</a> · <a href="#bugs">Something not working?</a>
</nav>

<section id="start">
  <h2>Getting started</h2>
  <p>Once your site's ready, do these first:</p>
  <ol>
    <li><strong>Write a post.</strong> Use the box at the top of <strong>Home</strong>, and press <strong>Post</strong>. Only your
      friends will see it.</li>
    <li><strong>Invite a friend.</strong> Go to <strong>Friends</strong>, then <strong>Add a friend</strong>, and press
      <strong>Invite a friend</strong>. If they're new, the invite shows them how to get a site.</li>
    <li><strong>Put afterwrd on your home screen</strong>, so it opens like an app. Tap your picture at the top right, then
      <strong>Add to home screen</strong>.</li>
    <li><strong>Add a picture of yourself.</strong> Tap your picture, then <strong>Your profile</strong>.</li>
  </ol>
  <p>Your posts, and everything from your friends and groups, appear together on <strong>Home</strong>, newest first.</p>
</section>

<section id="friends">
  <h2>Making friends</h2>
  <p>On most social networks you look people up, and the site suggests people you may know. afterwrd does neither. There's no
  directory of who's here, so nobody can search for you, and you can't search for them.</p>
  <p>Your list of friends is private too. Nobody can look through it, not even your friends. (People can still see your name
  where you comment, and in groups you're in.)</p>
  <p>So it works more as it does in life: you <strong>invite</strong> people you know, and friends <strong>introduce</strong> you to
  people they know. Nobody becomes your friend unless you've both said yes.</p>

  <h3>Add someone you know</h3>
  <details class="howto"><summary>Send them an invite</summary>
  <ol>
    <li>Go to <strong>Friends</strong>, then <strong>Add a friend</strong>, and press <strong>Invite a friend</strong>.</li>
    <li>Press <strong>Share</strong> or <strong>Copy</strong>, and send it to them however you usually talk.</li>
    <li>You're friends as soon as they use it. <strong>Home</strong> tells you who it was.</li>
  </ol>
  <p>It works whether they have a site or not: if they're new, it shows them how to get one. Each invite is for one person. It works
  once, for a week, and whoever uses it first is your friend, so send it only to the person it's for.</p>
  </details>
  <details class="howto"><summary>Add someone who's with you</summary>
  <p>Make an invite in the same way. They can point their phone's camera at the square code on your screen. Or, on their own
  site, they can type the short code into <strong>Add a friend</strong>.</p>
  </details>
  <details class="howto"><summary>Use an invite you've been sent</summary>
  <p>Open it, and press <strong>I have a site</strong>, or <strong>I'm new</strong> if you haven't one yet. If that doesn't work, go to
  <strong>Friends</strong>, then <strong>Add a friend</strong>, and paste the invite there, or type its code.</p>
  </details>
  <details class="howto"><summary>Invite people from your Facebook friends list</summary>
  <p>If you brought your Facebook friends list with you, it's on your <strong>Friends</strong> page. Press <strong>Invite</strong> beside
  someone's name to make an invite for them. Only you see the list.</p>
  </details>

  <h3>Ask someone you've come across</h3>
  <details class="howto"><summary>Someone in a group with you</summary>
  <p>Open the group, then <strong>Members</strong>, and press <strong>Ask to be friends</strong> beside their name.</p>
  </details>
  <details class="howto"><summary>Someone who comments on a friend's post</summary>
  <p>Tap their name on the comment, and ask to be friends. Your request reaches them through the friend you share.</p>
  </details>
  <p>They choose whether to say yes. When someone asks you, it shows on <strong>Home</strong> and <strong>Friends</strong>: press
  <strong>Approve</strong> or <strong>Decline</strong>. They see nothing of yours unless you approve.</p>

  <h3>Introduce people</h3>
  <p>If two of your friends would get on, you can introduce them, as you might at a party. Each is told about the other, and that
  it was you. Then it's up to them: either can ask the other to be friends, or leave it. Nobody else is told.</p>
  <details class="howto"><summary>Introduce two friends</summary>
  <ol>
    <li>On <strong>Friends</strong>, press <strong>Introduce</strong> beside one of them.</li>
    <li>Choose who to introduce them to, and say why they'd get on, if you like.</li>
    <li>Press <strong>Introduce them</strong>.</li>
  </ol>
  </details>
  <details class="howto"><summary>Introduce several friends at once</summary>
  <p>This is handy for a family, a book club or old school friends. At the top of <strong>Friends</strong>, press
  <strong>Introduce friends to each other</strong> (it's there once you have three friends), and tick everyone. Each of them is told
  about all the others.</p>
  </details>
  <details class="howto"><summary>Be introduced to someone</summary>
  <p>Ask a friend you both know to introduce you. It shows on <strong>Home</strong> and <strong>Friends</strong>: press
  <strong>Be friends</strong> to ask them, or <strong>Not now</strong>.</p>
  </details>
</section>

<section id="howto">
  <h2>How do I…?</h2>
  <p class="meta">Tap a question to open it.</p>
  <h3>Friends</h3>
  <details class="howto"><summary>Stop seeing someone, or remove them</summary>
  <p>Open their page from <strong>Friends</strong>, then its ⌄ menu. <strong>Mute</strong> hides their posts, and you stay
  friends. <strong>Remove friend</strong> ends the friendship.</p>
  <p>To stop hearing from someone at all, choose <strong>Block</strong>: it's in the ⌄ menu on their comments, and beside their name
  in a group's <strong>Members</strong>. If you're friends, it ends that too. They aren't told you've muted or blocked them.</p>
  </details>
  <h3>Posts and photos</h3>
  <details class="howto"><summary>Post something</summary>
  <ol>
    <li>On <strong>Home</strong>, write in the box at the top. Press <strong>Add photos</strong> or <strong>Poll</strong> if you want one.</li>
    <li>To show it to only some friends, press <strong>Friends</strong> under the box and choose who.</li>
    <li>Press <strong>Post</strong>.</li>
  </ol>
  </details>
  <details class="howto"><summary>Change or delete a post</summary>
  <p>Open the ⌄ menu on the post. You can change the words for 15 minutes, until someone replies. You can delete it any time.</p>
  </details>
  <details class="howto"><summary>Remove a comment, or turn comments off</summary>
  <p>On your own posts, the ⌄ menu beside a comment removes it, whoever wrote it. The ⌄ menu on the post turns comments off.</p>
  </details>
  <h3 id="diary">Your diary</h3>
  <p>A place to write things down just for yourself. Nobody else can read it: not your friends, not whoever runs your site's
  computers, and not us.</p>
  <details class="howto"><summary>Write in my diary</summary>
  <p>Tap your picture, then <strong>Diary</strong>, and write in the box. Or write on <strong>Home</strong>: press
  <strong>Friends</strong> under the box, and choose <strong>Diary</strong>.</p>
  <p>Add a label, such as Health or Garden, to find entries on the same subject later.</p>
  </details>
  <details class="howto"><summary>How it's different from a post</summary>
  <ul>
    <li><strong>Only you see it.</strong> Friends aren't told about it, and can't like it or comment on it.</li>
    <li><strong>It's words only.</strong> Photos and polls can't go in your diary yet.</li>
    <li><strong>You can't change an entry</strong> once it's saved, but you can delete it.</li>
    <li><strong>It can be locked.</strong> Your other posts are there whenever you're signed in. Your diary can be locked as
      well.</li>
  </ul>
  </details>
  <details class="howto"><summary>Lock and unlock it</summary>
  <p>Press <strong>Lock</strong> at the top of your diary, and <strong>Unlock</strong> to open it again with your face,
  fingerprint or PIN. It stays unlocked on that device until you lock it or sign out, so lock it if someone else uses your
  phone.</p>
  <p>You might be asked for your recovery code the first time you open it on a new device, or after signing out.</p>
  </details>
  <details class="howto"><summary>If I lose my phone, or my recovery code</summary>
  <p><strong>Lost your phone?</strong> Your diary is safe. On another device, remove the lost phone in <strong>Your devices</strong>,
  then open your diary there. Your recovery code always opens it.</p>
  <p><strong>Lost your recovery code?</strong> While you can still open your diary, make a new code in <strong>Your
  devices</strong>. If you lose the code and every device, nobody can open your diary again, not even us.</p>
  </details>
  <h3>Groups and events</h3>
  <details class="howto"><summary>Start a group, or join one</summary>
  <p>To start one, go to <strong>Groups</strong> and press <strong>Start a group</strong>. Then make an invite link under
  <strong>Members</strong>, and send it to the people you want in it.</p>
  <p>To join one, copy the invite link you were sent, paste it at the top of <strong>Groups</strong>, and press
  <strong>Join</strong>. The group's admins decide who's in.</p>
  </details>
  <details class="howto"><summary>Make an event</summary>
  <ol>
    <li>Go to <strong>Events</strong>, and press <strong>Make an event</strong>.</li>
    <li>Say what, when and where, and tick the friends to invite. Only they see it.</li>
    <li>Press <strong>Make the event</strong>. As they answer, the event shows who's going.</li>
  </ol>
  </details>
  <h3>Your phone and other devices</h3>
  <details class="howto"><summary>Use afterwrd on another phone or computer</summary>
  <ol>
    <li>On a device you already use, tap your picture, then <strong>Your devices</strong>, and press <strong>Add a device</strong>.</li>
    <li>Open the link it makes on the new device, and make a passkey there. The link works once, within an hour.</li>
    <li>Back on the first device, press <strong>Let it sign for you</strong>. Then press <strong>Continue</strong> on the new one.</li>
  </ol>
  </details>
  <details class="howto"><summary>Turn notifications on or off</summary>
  <p>Tap your picture, then <strong>Your devices</strong>, and look under <strong>Notifications</strong>. Your phone buzzes only for
  events, when someone mentions you, and if someone reports that something on your post, or in a group you help run, might be
  illegal. On an iPhone, add afterwrd to your home screen first.</p>
  </details>
  <details class="howto"><summary>Get back in if I've lost my phone</summary>
  <p>If you have another device you sign in on, use that, and remove the lost one in <strong>Your devices</strong>.</p>
  <p>If not, open your site on a new phone or computer and press <strong>Lost your device?</strong> You get back in through
  your Cloudflare account. Then use your recovery code, in <strong>Your devices</strong>, so you can post again.
  That part takes 7 days.</p>
  </details>
  <h3>Facebook, and your own copy</h3>
  <details class="howto"><summary>Bring my Facebook posts and photos</summary>
  <ol id="facebook">
    <li>On Facebook, open <a href="https://accountscenter.facebook.com/info_and_permissions/dyi/" target="_blank" rel="noopener">Download your information</a>.</li>
    <li>Choose your profile, then <strong>All available information</strong>. Set the format to <strong>JSON</strong> (it won't work
      without this) and media quality to <strong>High</strong>.</li>
    <li>Wait for Facebook's email. It can take minutes, or up to a day. Then download the zip file, or files.</li>
    <li>On your site, tap your picture, then <strong>Import</strong>. Choose the files, tick what to bring, and press
      <strong>Import and publish</strong>. A computer is easiest if there's a lot.</li>
  </ol>
  <p>It all appears under <strong>Memories</strong>, behind your picture. Friends see your old posts and photos only if you
  say so there.</p>
  </details>
  <details class="howto"><summary>Keep a copy of everything</summary>
  <p>Tap your picture, then <strong>Download everything</strong>. You get one zip file, to keep or to bring to another afterwrd
  site. Keep it somewhere safe: it has everything in it.</p>
  </details>
</section>

<section id="how">
  <h2>How afterwrd works</h2>
  <p><strong>Everyone has their own site.</strong> Yours runs in your own Cloudflare account (or on your own server), and only you
  sign in to it. Your friends see your posts from their own sites.</p>
  <p><strong>There's no company in the middle.</strong> Nobody else holds your posts, shows you adverts or chooses what you see.</p>
  <p><strong>Nothing is public.</strong> Only your friends see what you post, and only a group's members see what's posted there.
  Each group has a site of its own, in its owner's Cloudflare account (or on their server).</p>
  <p><strong>What you write is signed by your device</strong>, so nobody else can write as you, not even your site's host.</p>
  <p><strong>It never nags.</strong> Replies, mentions and invitations wait under <strong>Notifications</strong> until you look.</p>
</section>

<section id="site">
  <h2>Looking after your site</h2>
  <h3>Your Cloudflare account is the key to your site</h3>
  <p>Anyone who gets into it can get into your site. So look after however you sign in to it: your Apple or Google
  account, or a strong password you use nowhere else. If you can, keep an account just for afterwrd.</p>
  <h3>Your recovery code</h3>
  <p>If you lose every phone and computer that signs for you, your recovery code lets you sign again (it takes 7 days, and
  any devices you still have are told, in case it isn't you). Your site doesn't keep it: write it down, or keep it in your
  password manager. You can use it, or make a new one, in <strong>Your devices</strong>.</p>
  <h3>Your devices</h3>
  <p>Open device links only on your own phones and computers. If <strong>Your devices</strong> lists one you don't recognise,
  remove it, or sign out everywhere.</p>
  <h3>Updates and friends' checks</h3>
  <p>Your site updates itself, and your friends' sites check it now and then. Both are part of setting up, and if either isn't
  on, <strong>Home</strong> asks you to finish. A
  check looks at whether your site is running exactly a signed afterwrd release, set up as afterwrd sets it up, and
  whether every version of its code uploaded since the last check was one too. It never reads anything else in your
  Cloudflare account.</p>
  <p><strong>Only ever press Allow on Cloudflare's page after pressing a button on your own site, or on
  install.afterwrd.app.</strong> afterwrd never sends you there from a link, not even a friend's. A site with an address made to look like yours could get your
  Cloudflare access that way.</p>
  <h3 id="checks">If a check finds something</h3>
  <p>Your <strong>Update</strong> page says so, and shows what it found.</p>
  <ul>
    <li><strong>"Couldn't check"</strong> usually means your site or Cloudflare was busy. There's nothing to do unless it
      keeps happening.</li>
    <li><strong>"Needs a look"</strong>:
      <ol>
        <li>Read what it found. If the check was on an older afterwrd than your site runs now, it checks again within a day
          or so.</li>
        <li>If you didn't change anything in Cloudflare yourself, then until it's sorted, don't post or import anything
          private, and don't open device links.</li>
        <li>Sign in to Cloudflare. If you use a password there, change it; if you use Apple or Google, check
          that account is still only yours. Then look in the account's Audit Log (under
          Manage Account) for sign-ins or changes you didn't make. Remove any API tokens (My Profile → API Tokens) or
          Connected Applications (My Profile → Connected Applications) you don't recognise.</li>
        <li>Put afterwrd's own code back: on <strong>Update</strong>, press <strong>Put your site back as released</strong>, or
          type <strong>install.afterwrd.app/repair</strong> into your browser yourself. It's done from there, not from your
          site, and keeps your posts, photos, friends and settings.</li>
        <li>Then give your site a new key, in <a href="/_admin#site-key">Your devices</a>: whoever changed your site may have
          kept a copy of the key it has, and could go on acting as your site with it. The new one takes over after 7 days, or
          at once if you use your recovery code.</li>
        <li>Tell us privately, at <a href="mailto:security@afterwrd.app">security@afterwrd.app</a>, with what it found.
          We'll help you with anything else.</li>
      </ol></li>
    <li>A site you've only just installed, and haven't used yet? Start again cleanly instead: see
      <a href="https://afterwrd.app/check/#wrong">what to do with a new site</a>.</li>
    <li>If your site's check of a friend's finds something, your Update page says so: let them know, so they can look.</li>
  </ul>
</section>

<section id="safe">
  <h2>Staying safe</h2>
  <p class="lede">afterwrd has no company behind it that reads posts or takes them down. Each person looks after their own
  posts, and each group's admins look after their group.</p>

  <section id="afterwrd">
  <h3>On afterwrd itself</h3>
  <ul>
    <li>On your own posts, you can remove anyone's comment, or turn comments off.</li>
    <li>Mute someone to stop seeing their posts, and stay friends. Block them to stop hearing from them at all. Neither is
      told.</li>
    <li>Something in a group worries you? <strong>Tell the admins</strong>, from its ⌄ menu. Someone else's comment on a
      friend's post? Tell that friend, the same way. Only they see it, whoever wrote it isn't told, and you can choose not
      to be named.</li>
    <li>In a group, its admins can remove posts, comments and members, and anyone can leave.</li>
  </ul>
</section>

  <p class="lede">When something's wrong that they can't or won't put right, or that's too serious to leave to them, these are
  the people to turn to. They're in the UK; elsewhere, your local police and services.</p>
  <ul>
    <li><a href="https://www.ceop.police.uk/">CEOP</a>, part of the National Crime Agency, is for children and young people
      worried about sexual abuse online, or about how someone has been talking to them online.</li>
    <li>The <a href="https://revengepornhelpline.org.uk/how-can-we-help/how-to-get-in-touch/">Revenge Porn Helpline</a> gives
      confidential advice to adults in the UK affected by intimate image abuse, including help getting pictures taken down.</li>
    <li>The <a href="https://www.nationalbullyinghelpline.co.uk/contact.html">National Bullying Helpline</a> gives free,
      confidential advice on bullying of every kind, including online and at work.</li>
    <li><a href="https://www.samaritans.org/how-we-can-help/contact-samaritan/">Samaritans</a> are there to talk to, any time,
      day or night, for free.</li>
  </ul>
</section>

<section id="bugs">
  <h2>Something not working?</h2>
  <ol>
    <li><strong>Update first.</strong> Many problems are already fixed in a newer release: see <strong>Update</strong>, behind
      your picture.</li>
    <li><strong>Tell us.</strong> Email <a href="mailto:hello@afterwrd.app">hello@afterwrd.app</a>, or, if you have a GitHub
      account, <a href="https://github.com/afterwrd/afterwrd/issues">open an issue</a>. Say what you were doing, what you
      expected and what happened instead, and which phone or computer and browser you were using. A screenshot helps.
      ${version ? html`This site runs afterwrd <strong>${version}</strong>.` : html`Your site's version is at the bottom of the menu behind your picture.`}</li>
    ${details && html`<li>${details}</li>`}
    <li>Please don't send passwords, recovery codes or anything private, and don't post other people's names or words in a
      public issue.</li>
    <li><strong>A security problem?</strong> Don't post it in public: email <a href="mailto:security@afterwrd.app">security@afterwrd.app</a>
      instead.</li>
  </ol>
</section>`;
