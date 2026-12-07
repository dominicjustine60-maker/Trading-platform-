import logging

log = logging.getLogger("dstj.mail")


def send_reset_link(email: str, link: str) -> None:
    """No email provider is wired up yet. In development the link is written to the server log.
    Replace this body with SMTP or a provider API (Resend, SES, Mailgun) before going live."""
    log.warning("Password reset link for %s: %s", email, link)
