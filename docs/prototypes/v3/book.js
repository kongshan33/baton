const renderBook = (mode) => {
  document.querySelector('#extra').innerHTML = extras
    .map((f) => {
      const path = shot(number(f.id) + '-' + f.key, mode);
      return `<article><a class="preview" href="${path}"><img loading="lazy" src="${path}" alt="${f.title}"></a><div class="line"><b><small>${number(f.id)}</small> ${f.title}</b><a href="${path}">原图 ↗</a></div><p>${f.note}</p><a class="reopen" href="walkthrough.html${mode === 'mobile' ? '?narrow=1' : ''}#${number(f.id)}">回到交互 · ${f.via} →</a></article>`;
    })
    .join('');
  document.body.dataset.mode = mode;
  document.querySelector('#pages').innerHTML = groups
    .map(
      (g, index) =>
        `<section id="group${index}"><h2>${g}</h2><div class="cards">${frames
          .slice(index * 6, index * 6 + 6)
          .map(
            (f) => `<article id="frame${number(f.id)}">
   <a class="preview" href="walkthrough.html${mode === 'mobile' ? '?narrow=1' : ''}#${number(f.id)}"><img loading="lazy" alt="${f.title} · 进入交互" src="${shot(f.id, mode)}"></a>
   <div class="line"><b><small>${number(f.id)}</small> ${f.title}</b><a href="${shot(f.id, mode)}">原图 ↗</a></div>
   <p>${f.note}</p></article>`,
          )
          .join('')}</div></section>`,
    )
    .join('');
};
document.querySelector('#chapters').innerHTML = groups
  .map((g, i) => `<a href="#group${i}">${number(6 * i + 1)}　${g}</a>`)
  .join('');
document
  .querySelector('#chapters')
  .insertAdjacentHTML('beforeend', '<a href="#more">＋　12 张细节图</a>');
document.querySelectorAll('button[data-mode]').forEach(
  (btn) =>
    (btn.onclick = () => {
      document
        .querySelectorAll('button[data-mode]')
        .forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      renderBook(btn.dataset.mode);
    }),
);
renderBook('desktop');
