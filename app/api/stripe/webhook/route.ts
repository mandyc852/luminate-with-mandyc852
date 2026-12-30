import { type NextRequest, NextResponse } from "next/server"
import Stripe from "stripe"
import { Resend } from "resend"
import { supabase } from "@/lib/supabase"

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!)
}

function getResend() {
  return new Resend(process.env.RESEND_API_KEY)
}

const ADMIN_EMAIL = "mandy@lumina-consults.com"

export async function POST(request: NextRequest) {
  const body = await request.text()
  const signature = request.headers.get("stripe-signature")

  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 })
  }

  let event: Stripe.Event
  try {
    event = getStripe().webhooks.constructEvent(
      body,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET!
    )
  } catch (err) {
    console.error("Stripe signature verification failed:", err)
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 })
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session

    // Lumina CPT Academy takes payments on the same Stripe account. Its checkouts carry the learner's
    // user_id: they are not IPO Path bookings, so nothing is recorded or emailed here.
    if (session.metadata?.user_id) return NextResponse.json({ received: true })

    const email = session.customer_details?.email ?? session.customer_email
    const name = session.customer_details?.name ?? ""
    const amount = session.amount_total ? session.amount_total / 100 : 0
    const currency = (session.currency ?? "usd").toUpperCase()

    // 1. Log to Supabase
    try {
      await supabase.from("ipo_path_bookings").insert({
        email: email?.toLowerCase().trim(),
        name: name || null,
        stripe_session_id: session.id,
        stripe_payment_intent: session.payment_intent as string | null,
        amount_paid: amount,
        currency,
      })
    } catch (dbErr) {
      console.error("Supabase insert error:", dbErr)
    }

    // 2. Alert email to Mandy. No email goes to the buyer.
    if (process.env.RESEND_API_KEY) {
      try {
        await getResend().emails.send({
          from: "MandyC. Site <hey@mandyc.me>",
          to: ADMIN_EMAIL,
          subject: `New IPO Path booking — ${name || email}`,
          html: `
            <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 40px 20px; color: #1a2a3a;">
              <h2 style="font-size: 20px; margin-bottom: 16px;">New IPO Path Assessment Booking</h2>
              <table style="font-size: 15px; line-height: 1.8; color: #3d4f5f;">
                <tr><td style="padding-right: 16px; font-weight: 600;">Name</td><td>${name || "—"}</td></tr>
                <tr><td style="padding-right: 16px; font-weight: 600;">Email</td><td><a href="mailto:${email}" style="color: #c9a227;">${email}</a></td></tr>
                <tr><td style="padding-right: 16px; font-weight: 600;">Amount</td><td>${currency} ${amount.toLocaleString()}</td></tr>
                <tr><td style="padding-right: 16px; font-weight: 600;">Stripe session</td><td style="font-size: 12px; color: #888;">${session.id}</td></tr>
              </table>
            </div>
          `,
        })
      } catch (alertErr) {
        console.error("Admin alert email error:", alertErr)
      }
    }
  }

  return NextResponse.json({ received: true })
}
