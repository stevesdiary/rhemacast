import type { Metadata } from "next"
import { SITE } from "../../../_lib/site"

export const metadata: Metadata = {
  title: "Cookie Policy",
  description: `How Rhema by ${SITE.legalName} uses cookies and similar technologies.`,
}

const EFFECTIVE = "1 January 2025"
const CONTACT = "hello@openbezal.com"

export default function CookiesPage() {
  return (
    <>
      <h1>Cookie Policy</h1>
      <p className="lead">Effective: {EFFECTIVE}</p>

      <p>
        This policy explains how <strong>{SITE.legalName}</strong> uses cookies
        and similar technologies on <strong>openrhema.com</strong>.
      </p>

      <h2>1. What are cookies?</h2>
      <p>
        Cookies are small text files stored in your browser when you visit a
        website. They help the site remember your preferences and understand how
        you use it.
      </p>

      <h2>2. What we use</h2>

      <h3>Strictly necessary</h3>
      <p>
        We do not use tracking or advertising cookies. The only storage we use is:
      </p>
      <ul>
        <li>
          <strong>Session storage</strong> — used by the customer portal and admin
          dashboard to hold your session token while your browser tab is open.
          This is cleared automatically when you close the tab.
        </li>
      </ul>

      <h3>Analytics</h3>
      <p>
        We do not currently use any third-party analytics or tracking scripts on
        this website.
      </p>

      <h3>Third-party embeds</h3>
      <p>
        This website does not embed third-party content (YouTube, social widgets,
        etc.) that would set their own cookies.
      </p>

      <h2>3. How to control cookies</h2>
      <p>
        You can clear session storage at any time by closing the browser tab or
        using your browser&apos;s developer tools. Most browsers also allow you to
        block or delete cookies via their settings.
      </p>

      <h2>4. Changes to this policy</h2>
      <p>
        If we introduce analytics or other cookies in the future we will update
        this policy and, where required by law, ask for your consent.
      </p>

      <h2>5. Contact</h2>
      <p>
        Questions? Email <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.
      </p>
    </>
  )
}
