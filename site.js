(() => {
  // 以公共脚本的位置为站点根目录，兼容 GitHub Pages 的仓库子路径。
  const root = new URL('.', document.currentScript.src);
  const page = document.documentElement;
  const query = new URLSearchParams(location.search);
  // Old links (objective3/?objective=4 or a sampling section) now go to the Objective 4 folder.
  if (page.dataset.objective === '3' && (query.get('objective') === '4' ||
      (!query.has('objective') && /^#(sampling|check|concrete|replay|files)$/.test(location.hash)))) {
    query.delete('objective');
    location.replace(new URL('objective4/?' + query + location.hash, root));
  }
  // Objectives 3 and 4 share one scenario address; app.js keeps those two menu links on the selected scenario.
  const shared = page.dataset.objective === '3' || page.dataset.objective === '4';
  const current = Number(page.dataset.objective);
  const names = ['Camera observations', 'Crash records', 'Simulation API', 'Sampling & replay', 'Simulation & visualisation'];
  const paths = ['objective1/', 'objective2/', 'objective3/', 'objective4/', 'objective5/'];
  document.addEventListener('DOMContentLoaded', () => {
    const menu = document.createElement('div');
    menu.id = 'objectives';
    menu.popover = 'auto';
    const button = document.createElement('button');
    button.className = 'objective-switch';
    button.popoverTargetElement = menu;
    button.textContent = 'Objective ' + current;
    document.querySelector('nav').prepend(button, menu);
    names.forEach((name, i) => {
      const link = document.createElement('a');
      link.href = new URL(paths[i], root);
      link.innerHTML = '<strong>O' + (i + 1) + '</strong>' + name;
      if (i + 1 === current) link.setAttribute('aria-current', 'page');
      if (shared && (i === 2 || i === 3)) link.dataset.view = i + 1;
      menu.append(link);
    });
  });
})();
