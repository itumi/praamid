# Paying with Apple Pay / Google Pay

Apple Pay only works on praamid's own verified domain (`praamid.ee`), not on the
`itumi.duckdns.org` proxy. praamid's checkout loads a booking only from its own
`localStorage`, and its CSP blocks pulling the booking from our server — so the
booking is passed in the **URL hash** and a tiny **bookmarklet** writes it into
praamid's storage, then opens checkout. The proxy is not involved at all.

## One-time setup (per phone)

1. In Safari, bookmark any page (Share → Add Bookmark). Name it **Pay praamid**.
2. Bookmarks → Edit → open **Pay praamid** → replace its **address** with the
   single line below (it must start with `javascript:`):

```
javascript:(function(){try{var h=decodeURIComponent(location.hash.slice(1)),p=h.split('|');if(p.length<2){alert('Open the booking link first, then tap this.');return;}localStorage.setItem('bookingUid',p[0]);localStorage.setItem('customerContact',p[1]);localStorage.setItem('customerContactExpiration',String(Date.now()+14*60*1000));localStorage.setItem('cookie-usage-agreed','true');location.href='/portal/ticket/checkout';}catch(e){alert('Error: '+e);}})()
```

## Each time you book

1. Run the booker — it prints an **Apple Pay link** like
   `https://www.praamid.ee/portal/ticket/departure#<uid>|<email>`.
2. Open that link on your phone (lands on the real praamid.ee).
3. Tap the **Pay praamid** bookmark → it jumps to checkout with your held ticket.
4. Choose **Apple Pay** and pay. (Hold lasts ~14 minutes.)

## Notes

- The email in the link is the booking's access key — it must match the email
  the booking was made with.
- If you tap the bookmark and it says "Open the booking link first", you're not
  on the hash link — open the booker's link again, then tap the bookmark.
- Bank link / card payments don't need any of this; use the proxy `/__pay` page.
