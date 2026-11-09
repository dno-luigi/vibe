import { Page } from "@wron/kit";
import { CONTACT } from "../data/site";

export default function Terms() {
  return (
    <Page title="Terms" description="The terms for using Vibe Microsite Builder: building, previewing, exporting and publishing small Markdown, HTML and CSS sites.">
      <section className="mx-auto max-w-page px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
        <div className="prose prose-invert max-w-2xl prose-headings:font-display prose-headings:tracking-[-0.02em] prose-a:text-primary">
          <h1>Terms</h1>
          <p>Written November 4, 2026.</p>

          <h2>What the tool does</h2>
          <p>Vibe Microsite Builder turns a plain description into a small page written in Markdown, HTML and CSS. You can edit the code, preview it, copy it, download it as a single HTML file or a ZIP, and, with an account, publish it to a shareable link.</p>

          <h2>Free and paid use</h2>
          <p>The tool is free with limits, and paid access gives you more. Exact limits and prices are not yet set. The tool will show the limits that apply before an action uses them.</p>

          <h2>Your pages</h2>
          <p>The pages you make are yours. You are responsible for what you publish, including text, links and pictures, and for checking that custom styling stays readable and accessible.</p>

          <h2>Generated code</h2>
          <p>Generated code is a starting point. Review it before you rely on it. If generation or publishing is unavailable, the tool says so and keeps your work; it never shows a made-up result.</p>

          <h2>Templates from generated pages</h2>
          <p>
            On the free and starter plans, a successfully generated page may be added to the template library so other
            people can start from its layout and styling. Before it is stored we remove all text content, images, links
            and personal data: a template holds only structure, colour, typography and spacing, and it is not linked to
            your account. Pages generated on a paid plan stay private and are not added to the library.
          </p>
          <p>
            By using the free or starter plan you give us a perpetual, worldwide, royalty-free licence to reuse that
            structure and styling in the library. You keep ownership of your own page and its content.
          </p>

          <h2>Contributor credits</h2>
          <p>
            If you opt in as a contributor, templates you contributed can be shown with your display name, and you earn
            credits when paying accounts generate pages from them. Credits are not money. You can spend them on
            subscription months at any time, instantly, with no paperwork.
          </p>
          <p>
            To receive a cash payout instead you must first complete tax onboarding: a W-9 if you are in the United
            States, a W-8BEN if you are outside it, plus a payout account and a minimum balance of $25. In the United
            States, payouts of $600 or more in a calendar year are reported on a 1099-NEC. Until onboarding is
            complete, your balance stays as credits and keeps paying for subscription months. We do not withhold tax
            for you and we do not give tax advice; what you owe on a payout is your responsibility. Credits cannot be
            transferred to another account and expire after 24 months of account inactivity.
          </p>

          <h2>Duplicate accounts and page fingerprints</h2>
          <p>
            The free allowance is small on purpose, and it is not meant to be reset by creating another account. To keep
            it that way we keep a technical fingerprint of each generated page: a hash of its stylesheet, its colours and
            type, and a word hash of the brief you typed. It is compared only against our own past generations, it is
            never shown to anyone, and it is never sold or shared with third parties. It exists to recognise the same
            person returning under a new address or email, and for nothing else.
          </p>
          <p>
            Payments work by Cash App or Chime transfer. We show the amount and where to send it, you send it, and we
            mark it received; your plan then runs from that day. We never ask for card details because we do not take
            card payments.
          </p>

          <h2>Published links</h2>
          <p>Anyone with the link can see a published page. You can unpublish or delete your sites from My sites.</p>

          <h2>Contact</h2>
          <p>Questions about these terms: <a href={`mailto:${CONTACT.email}`}>{CONTACT.email}</a> or <a href={CONTACT.phoneHref}>{CONTACT.phoneDisplay}</a>.</p>
        </div>
      </section>
    </Page>
  );
}
