(async function loadSharedLessons() {
  const status = document.getElementById('lesson-status');
  const challenge = document.getElementById('challenge');
  const lessonIds = ['welcome', 't1', 't2', 'maps'];
  try {
    const response = await fetch('../index.html');
    if (!response.ok) throw new Error('Could not load the shared lessons.');
    const source = new DOMParser().parseFromString(await response.text(), 'text/html');
    const panels = lessonIds.map(id => {
      const panel = source.querySelector('#main > [data-step-panel="'+id+'"]');
      if (!panel) throw new Error('Missing lesson: '+id);
      for (const image of panel.querySelectorAll('img[src]')) {
        image.src = new URL(image.getAttribute('src'), response.url).href;
      }
      return panel;
    });
    panels[0].querySelector('.eyebrow').textContent = 'Quantitative MRI practical';
    panels[0].querySelector('h1').textContent = 'Level 7 quantitative MRI lab';
    panels[0].querySelector('.lede').textContent = 'Explore real phantom data, fit T1 and T2, and investigate how sampling affects maps. Then design a protocol and write your own forward model in the Level 7 challenge.';
    challenge.before(...panels);
    const script = document.createElement('script');
    script.src = '../app.js?v=20261207-advanced';
    script.dataset.lessonsOnly = 'true';
    script.addEventListener('error', () => showLoadError(), {once:true});
    document.body.append(script);
  } catch (error) {
    showLoadError();
  }

  function showLoadError() {
    status.textContent = 'Error: The shared lab activities could not load. Reload the page over localhost or GitHub Pages.';
    challenge.classList.add('active');
  }
})();
