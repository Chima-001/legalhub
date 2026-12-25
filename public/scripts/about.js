/* =========================================
   CURRENT YEAR
========================================= */

const year = document.querySelector("#year");

if (year) {
    year.textContent = new Date().getFullYear();
}

document.getElementById("back-link").addEventListener("click", (e) => {
    e.preventDefault();
    if (document.referrer && document.referrer.includes(window.location.host)) {
        history.back();
    } else {
        window.location.href = "../index.html";
    }
});

// A native #contact jump can happen while the sign-in guard still hides the body.
// After reveal, restore that landing without moving ordinary About visits.
const contactTarget = document.getElementById("contact");
if (location.hash === "#contact" && contactTarget && document.getElementById("auth-page-blocker")) {
    const afterReveal = new MutationObserver(() => {
        if (document.getElementById("auth-page-blocker")) return;
        afterReveal.disconnect();
        if (location.hash !== "#contact") return;
        contactTarget.focus({ preventScroll: true });
        contactTarget.scrollIntoView({ behavior: "instant" });
    });
    afterReveal.observe(document.head, { childList: true });
}

/* =========================================
   SCROLL REVEAL
========================================= */

const revealElements = document.querySelectorAll(
    ".developer-card, .contribution, .section-heading, .philosophy-content, .cta-card"
);

const observer = new IntersectionObserver(
    (entries, observer) => {

        entries.forEach((entry) => {

            if (!entry.isIntersecting) {
                return;
            }

            entry.target.style.opacity = "1";
            entry.target.style.transform = "translateY(0)";

            observer.unobserve(entry.target);
        });

    },
    {
        threshold: 0.12
    }
);


/* Initial state */

revealElements.forEach((element) => {

    element.style.opacity = "0";
    element.style.transform = "translateY(30px)";

    element.style.transition =
        "opacity 0.7s ease, transform 0.7s ease";

    observer.observe(element);

});