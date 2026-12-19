import type { Metadata } from "next"
import { SITE } from "../../../_lib/site"

export const metadata: Metadata = {
  title: "Terms of Service",
  description: `Terms governing your use of Rhema by ${SITE.legalName}.`,
}

const EFFECTIVE = "1 January 2025"
const CONTACT = "hello@openbezal.com"

export default function TermsPage() {
  return (
    <>
      <h1>Terms of Service</h1>
      <p className="lead">Effective: {EFFECTIVE}</p>

      <p>
        These Terms of Service (&ldquo;Terms&rdquo;) govern your use of the Rhema
        desktop application and related services operated by{" "}
        <strong>{SITE.legalName}</strong> (&ldquo;we&rdquo;, &ldquo;us&rdquo;).
        By downloading, installing, or using Rhema you agree to these Terms.
      </p>

      <h2>1. The service</h2>
      <p>
        Rhema is a desktop application for real-time Bible verse detection and
        church media display. The core application is free and open-source under
        the MIT licence. Paid plans add live AI transcription powered by
        third-party speech-to-text providers.
      </p>

      <h2>2. Licences and activation</h2>
      <ul>
        <li>
          <strong>Free tier:</strong> No account required. You may use, copy, and
          modify the software under the terms of the MIT licence.
        </li>
        <li>
          <strong>Paid plans:</strong> A licence is issued to the email address
          used at checkout. Licences are non-transferable and may not be resold.
          Each plan specifies the number of devices that may be activated
          simultaneously.
        </li>
        <li>
          <strong>Trial:</strong> One free 14-day trial per email address and
          device. Trials may not be circumvented by using multiple email addresses
          or devices.
        </li>
      </ul>

      <h2>3. Acceptable use</h2>
      <p>You agree not to:</p>
      <ul>
        <li>Reverse-engineer or tamper with licence validation</li>
        <li>Share, resell, or sublicence paid activation codes</li>
        <li>Use the service in a way that violates applicable law</li>
        <li>
          Attempt to circumvent usage metering or consume hours beyond your plan
          allowance through automated means
        </li>
      </ul>

      <h2>4. Payment and refunds</h2>
      <p>
        Payments are processed by Paystack in Nigerian Naira (NGN). Subscriptions
        renew monthly. You may cancel at any time from the customer portal; access
        continues until the end of the current billing period.
      </p>
      <p>
        Refunds are considered on a case-by-case basis within 7 days of purchase
        if the service was materially unavailable. Contact{" "}
        <a href={`mailto:${CONTACT}`}>{CONTACT}</a> to request a refund.
      </p>

      <h2>5. Service availability</h2>
      <p>
        We aim for high availability but do not guarantee uninterrupted service.
        Planned maintenance will be announced where possible. We are not liable
        for downtime caused by third-party providers (Deepgram, Paystack, etc.).
      </p>

      <h2>6. Intellectual property</h2>
      <p>
        The Rhema source code is open-source (MIT). The Rhema name, logo, and
        brand assets are the property of {SITE.legalName} and may not be used
        without permission.
      </p>

      <h2>7. Disclaimer of warranties</h2>
      <p>
        Rhema is provided &ldquo;as is&rdquo; without warranty of any kind. We do
        not warrant that verse detection will be accurate in all circumstances,
        that transcription will be error-free, or that the service will meet your
        specific requirements.
      </p>

      <h2>8. Limitation of liability</h2>
      <p>
        To the maximum extent permitted by law, {SITE.legalName} shall not be
        liable for any indirect, incidental, or consequential damages arising from
        your use of Rhema.
      </p>

      <h2>9. Changes to these Terms</h2>
      <p>
        We may update these Terms. Continued use after changes constitutes
        acceptance. Material changes will be communicated by email to active
        licence holders.
      </p>

      <h2>10. Governing law</h2>
      <p>
        These Terms are governed by the laws of the Federal Republic of Nigeria.
        Disputes shall be resolved in the courts of Nigeria.
      </p>

      <h2>11. Contact</h2>
      <p>
        Questions? Email <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.
      </p>
    </>
  )
}
