/* Automatic four-slide hero for Ulimi wa Malawi homepage */
(() => {
  "use strict";
  const init = () => {
    const section = document.querySelector(".home-hero-slider");
    if (!section) return;
    const title = document.getElementById("homeHeroTitle");
    const description = document.getElementById("homeHeroDescription");
    const kicker = document.getElementById("homeHeroKicker");
    const image = document.getElementById("homeHeroImage");
    const imageLabel = document.getElementById("homeHeroImageLabel");
    const cta = document.getElementById("homeHeroCta");
    const count = document.getElementById("homeHeroCount");
    const topProgress = document.getElementById("siteLoadingProgress");
    const topTrack = document.querySelector(".site-loading-progress");
    const progressItems = [...section.querySelectorAll("[data-slide]")];
    const duration = 5000;
    const slides = [
      {image:"assets/images/hero_malawi_farm.jpg",alt:"Agricultural land and crops in Malawi",label:{en:"FARMING KNOWLEDGE",ny:"CHIDZIWITSO CHA ULIMI"},kicker:{en:"MALAWI AGRICULTURE • FARMING KNOWLEDGE",ny:"ULIMI WA MALAWI • CHIDZIWITSO CHA ULIMI"},title:{en:"Grow Smarter. Farm Better.",ny:"Limani Mwanzeru. Kokololani Bwino."},description:{en:"Discover practical farming techniques and crop guidance to support better decisions throughout the season.",ny:"Dziwani njira zothandiza za ulimi ndi malangizo a mbewu kuti mupange zisankho zabwino pa nyengo yonse ya ulimi."},cta:{en:"Explore Crop Library",ny:"Onani Laibulale ya Mbewu"},href:"pages/crops.html"},
      {image:"assets/images/market_grain.jpg",alt:"Agricultural produce and grain for sale in Malawi",label:{en:"MARKET INFORMATION",ny:"CHIDZIWITSO CHA MSIKA"},kicker:{en:"MALAWI AGRICULTURE • MARKET INFORMATION",ny:"ULIMI WA MALAWI • ZOKHUDZA MSIKA"},title:{en:"Know Your Market. Grow Your Income.",ny:"Dziwani Msika Wanu. Wonjezerani Ndalama."},description:{en:"Explore agricultural market information and make more informed decisions about where and when to sell.",ny:"Onani zambiri zokhudza misika ya zaulimi kuti mupange zisankho zabwino pa malo ndi nthawi yogulitsira zokolola."},cta:{en:"Visit Market Centre",ny:"Pitani ku Malo a Msika"},href:"pages/market-centre.html"},
      {image:"assets/images/pest_inspection.jpg",alt:"Crop inspection for pest and disease management",label:{en:"CROP PROTECTION",ny:"CHITETEZO CHA MBEWU"},kicker:{en:"MALAWI AGRICULTURE • CROP PROTECTION",ny:"ULIMI WA MALAWI • KUTETEZA MBEWU"},title:{en:"Protect Your Crops. Secure Your Harvest.",ny:"Tetezani Mbewu Zanu. Sungani Zokolola."},description:{en:"Learn to recognise common crop pests and diseases and find practical guidance for protecting your fields.",ny:"Phunzirani kuzindikira tizilombo ndi matenda ofala a mbewu, komanso kupeza malangizo othandiza poteteza minda yanu."},cta:{en:"Explore Pest & Disease Centre",ny:"Onani Malo a Tizilombo ndi Matenda"},href:"pages/pest-disease.html"},
      {image:"assets/images/calendar_planting.jpg",alt:"Crop planting and seasonal field preparation",label:{en:"SEASONAL PLANNING",ny:"KUKONZEKERA NYENGO"},kicker:{en:"MALAWI AGRICULTURE • SEASONAL PLANNING",ny:"ULIMI WA MALAWI • KUKONZEKERA NYENGO"},title:{en:"Plan Your Season. Prepare for Success.",ny:"Konzani Nyengo Yanu. Konzekerani Kupambana."},description:{en:"Use farming calendars and weather information to plan field activities and prepare for changing conditions.",ny:"Gwiritsani ntchito kalendala ya ulimi ndi chidziwitso cha nyengo pokonza ntchito za m'munda ndi kukonzekera kusintha kwa nyengo."},cta:{en:"Open Farming Calendar",ny:"Tsegulani Kalendala ya Ulimi"},href:"pages/crop-calendar.html"}
    ];
    let active = 0;
    let timer = null;
    const language = () => {
      const selected = document.querySelector(".lang-btn.active");
      const code = selected?.dataset.lang || document.documentElement.lang || "ny";
      return code === "en" ? "en" : "ny";
    };
    const render = (index) => {
      active = (index + slides.length) % slides.length;
      const slide = slides[active];
      const lang = language();
      title.textContent = slide.title[lang];
      description.textContent = slide.description[lang];
      kicker.textContent = slide.kicker[lang];
      imageLabel.textContent = slide.label[lang];
      cta.textContent = slide.cta[lang] + " →";
      cta.href = slide.href;
      image.alt = slide.alt;
      image.classList.add("is-changing");
      const nextImage = new Image();
      nextImage.onload = () => {
        image.src = slide.image;
        requestAnimationFrame(() => image.classList.remove("is-changing"));
      };
      nextImage.onerror = () => {
        image.src = slide.image;
        image.classList.remove("is-changing");
      };
      nextImage.src = slide.image;
      count.innerHTML = String(active + 1).padStart(2,"0") + " <span>/ 04</span>";
      progressItems.forEach((button,i) => {
        button.classList.toggle("is-active",i === active);
        if (i === active) button.setAttribute("aria-current","true");
        else button.removeAttribute("aria-current");
      });
      if (topTrack) {
        topTrack.classList.remove("is-running");
        void topTrack.offsetWidth;
        topTrack.classList.add("is-running");
      }
      if (topProgress) {
        topProgress.style.animation = "none";
        void topProgress.offsetWidth;
        topProgress.style.animation = "";
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { render(active + 1); schedule(); }, duration);
    };
    progressItems.forEach(button => button.addEventListener("click", () => {
      render(Number(button.dataset.slide));
      schedule();
    }));
    document.getElementById("homeHeroPrevious")?.addEventListener("click", () => {
      render(active - 1);
      schedule();
    });
    document.getElementById("homeHeroNext")?.addEventListener("click", () => {
      render(active + 1);
      schedule();
    });
    document.querySelectorAll(".lang-btn").forEach(button => button.addEventListener("click", () => {
      window.setTimeout(() => render(active), 0);
    }));
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) clearTimeout(timer);
      else schedule();
    });
    render(0);
    schedule();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, {once:true});
  else init();
})();
