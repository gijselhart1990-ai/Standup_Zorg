/* Netlify Function — wordt automatisch aangeroepen bij elke formulierinzending.
   Stuurt een bevestiging naar de klant zelf (Standup Zorg krijgt al een melding
   via Netlify Forms).

   Werkt met Brevo of Resend. Zet één van deze environment variables:
     BREVO_API_KEY   (aanbevolen: gratis 300 mails/dag, EU)
     RESEND_API_KEY
   Zonder sleutel doet deze functie niets en breekt er niets. */

'use strict';

const AFZENDER_NAAM = 'Standup Zorg';
const AFZENDER_EMAIL = 'info@standup-zorg.nl';
const ANTWOORD_NAAR = 'info@standup-zorg.nl';

exports.handler = async function (event) {
  const brevoKey = process.env.BREVO_API_KEY;
  const resendKey = process.env.RESEND_API_KEY;
  if (!brevoKey && !resendKey) return ok(); /* nog niet geconfigureerd */

  let payload;
  try {
    payload = JSON.parse(event.body || '{}').payload || {};
  } catch (e) { return ok(); }

  const formulier = payload.form_name || '';
  const d = payload.data || {};

  /* Recensies en reacties van organisaties gaan als mail naar Standup Zorg zelf
     (vast adres, niet naar de inzender) */
  if (formulier === 'recensie' || formulier === 'samenwerking') {
    await verstuur(brevoKey, resendKey, ANTWOORD_NAAR, '', interneOnderwerp(formulier, d), interneMail(formulier, d));
    return ok();
  }
  const email = String(d.email || '').trim();
  /* Ingekort: deze mail gaat naar een adres dat iedereen kan invullen,
     dus er mag zo min mogelijk vrije tekst van de inzender in terechtkomen. */
  const naam = String(d.naam || '').trim().slice(0, 60);

  /* Zonder geldig e-mailadres valt er niets te bevestigen */
  if (!/.+@.+\..+/.test(email)) return ok();

  let onderwerp, inhoud;

  if (formulier === 'aanmelding') {
    onderwerp = 'We hebben je aanmelding ontvangen';
    inhoud = blok(
      `Hoi${naam ? ' ' + voornaam(naam) : ''},`,
      `<p>Bedankt voor je bericht aan Standup Zorg. We hebben je aanmelding goed ontvangen
       en nemen <b>binnen twee werkdagen</b> contact met je op om een vrijblijvende
       kennismaking te plannen.</p>`,
      `<p>Heb je tussendoor een vraag? Bel gerust 06 - 570 236 74 of mail naar
       <a href="mailto:info@standup-zorg.nl">info@standup-zorg.nl</a>.</p>`
    );

  } else if (formulier === 'bestelling') {
    /* Dit formulier komt twee keer binnen: bij aanmaken en na betaling.
       Alleen ná een geslaagde betaling sturen we de klant een bevestiging. */
    const betaald = String(d.betaalstatus || '').toUpperCase().indexOf('BETAALD') === 0;
    if (!betaald) return ok();

    /* Authenticiteit: een 'bestelling'-bevestiging hoort alleen vanuit de Mollie-webhook
       te komen. Zet FORM_SECRET in Netlify; de webhook stuurt hetzelfde geheim mee.
       Externe POSTs zonder geldig geheim krijgen geen mail. Inert zolang FORM_SECRET
       niet is gezet, zodat de bestaande flow blijft werken. */
    const secret = process.env.FORM_SECRET;
    if (secret && String(d.auth || '') !== secret) return ok();

    onderwerp = 'Bedankt voor je bestelling bij Standup Zorg';
    inhoud = blok(
      `Hoi${naam ? ' ' + voornaam(naam) : ''},`,
      `<p>Bedankt voor je bestelling! We hebben je betaling ontvangen en maken je pakketje klaar.
       De levertijd is <b>7 tot 14 dagen</b>.</p>`,
      `<table style="border-collapse:collapse;font-size:14px;margin:18px 0">
         ${rij('Ordernummer', d.ordernummer)}
         ${rij('Bestelling', d.bestelling)}
         ${rij('Totaal', d.totaal)}
         ${rij('Bezorgadres', [esc(d.adres || ''), [esc(d.postcode || ''), esc(d.plaats || '')].filter(Boolean).join('  ')].filter(Boolean).join('<br>'), true)}
       </table>`,
      `<p>Vragen over je bestelling? Mail naar
       <a href="mailto:info@standup-zorg.nl">info@standup-zorg.nl</a> met je ordernummer.</p>`
    );

  } else {
    return ok(); /* onbekend formulier: niets doen */
  }

  await verstuur(brevoKey, resendKey, email, naam, onderwerp, inhoud);

  return ok();
};

async function verstuur(brevoKey, resendKey, email, naam, onderwerp, inhoud) {
  try {
    if (brevoKey) {
      await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': brevoKey, 'Content-Type': 'application/json', 'accept': 'application/json' },
        body: JSON.stringify({
          sender: { name: AFZENDER_NAAM, email: AFZENDER_EMAIL },
          to: [naam ? { email: email, name: naam } : { email: email }],
          replyTo: { email: ANTWOORD_NAAR },
          subject: onderwerp,
          htmlContent: inhoud
        })
      });
    } else {
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + resendKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: `${AFZENDER_NAAM} <${AFZENDER_EMAIL}>`,
          to: [email],
          reply_to: ANTWOORD_NAAR,
          subject: onderwerp,
          html: inhoud
        })
      });
    }
  } catch (err) {
    /* Mail mislukt: de inzending staat altijd nog in Netlify Forms */
  }
}

function interneOnderwerp(formulier, d) {
  const kort = v => String(v || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 60);
  const delen = formulier === 'samenwerking'
    ? ['Reactie organisatie', kort(d.organisatie), kort(d.samenwerking)]
    : ['Nieuwe recensie', kort(d.contact), kort(d.therapeut)];
  return delen.filter(Boolean).join(' · ');
}

function interneMail(formulier, d) {
  /* Vrije tekst: escapen, regels behouden, lengte begrenzen */
  const tekst = v => esc(String(v || '').trim().slice(0, 5000)).replace(/\n/g, '<br>');
  /* Aangevinkte checkboxes hebben elk een eigen veldnaam met dit voorvoegsel */
  const lijst = prefix => Object.keys(d).filter(k => k.startsWith(prefix)).map(k => d[k]).join(', ');
  const gepubliceerd = ['Mag gepubliceerd worden', d.toestemming === 'ja' ? 'Ja' : 'Nee'];
  const velden = formulier === 'samenwerking' ? [
    ['Organisatie', d.organisatie],
    ['Contactpersoon', d.contactpersoon],
    ['Functie', d.functie],
    ['Werkt samen met', lijst('met-')],
    ['Ondersteuning', lijst('vorm-')],
    ['Samenwerking', d.samenwerking],
    ['Wat goed gaat', d.goed],
    ['Effect bij cliënten of team', d.effect],
    ['Afstemming en verslaglegging', d.afstemming],
    ['Kan beter', d.beter],
    ['Wensen', d.wensen],
    ['Aanbevelen', d.aanbevelen],
    gepubliceerd
  ] : [
    ['Naam', d.anoniem === 'anoniem' ? 'Anoniem' : d.naam],
    ['Leeftijd', d.leeftijd],
    ['Therapeut', d.therapeut],
    ['Contact', d.contact],
    ['Over het contact', d['contact-toelichting']],
    ['Aanpak die paste', d.aanpak],
    ['Geleerd', d.geleerd],
    ['Meest bijgebleven', d.bijgebleven],
    ['Verbeterpunten', d.verbeterpunten],
    ['Aanraden', d.aanraden],
    ['Waarom', d['aanraden-toelichting']],
    gepubliceerd
  ];
  const titel = formulier === 'samenwerking' ? 'Nieuwe reactie van een organisatie' : 'Nieuwe recensie via de website';
  return blok(titel,
    `<table style="border-collapse:collapse;font-size:15px;margin:8px 0">
       ${velden.map(([l, v]) => rij(l, v ? tekst(v) : '', true)).join('')}
     </table>`);
}

function ok() { return { statusCode: 200, body: 'ok' }; }

function voornaam(naam) { return esc(naam.split(' ')[0]); }

function esc(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function rij(label, waarde, isHtml) {
  if (!waarde) return '';
  return `<tr>
    <td style="padding:6px 16px 6px 0;color:#54655C;vertical-align:top">${esc(label)}</td>
    <td style="padding:6px 0"><b>${isHtml ? waarde : esc(waarde)}</b></td>
  </tr>`;
}

function blok(aanhef, ...delen) {
  return `<div style="font-family:Helvetica,Arial,sans-serif;font-size:16px;line-height:1.7;color:#26332C;max-width:560px">
    <p style="font-size:18px;margin:0 0 16px"><b>${esc(aanhef)}</b></p>
    ${delen.filter(Boolean).join('\n')}
    <p style="margin-top:28px">Hartelijke groet,<br><b>Team Standup Zorg</b></p>
    <hr style="border:0;border-top:1px solid #dfe9e2;margin:24px 0">
    <p style="font-size:13px;color:#54655C;margin:0">
      Standup Zorg · Therapie, training en coaching in Midden-Nederland<br>
      06 - 570 236 74 · info@standup-zorg.nl · KvK 88657531
    </p>
  </div>`;
}
