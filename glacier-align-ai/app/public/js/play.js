'use strict';

(function () {
  var FIXED = 'A strategic partner that creates, connects, and grows brands through experiences, sponsorships, and high-impact campaigns.';
  var reduced = window.GlacierSnow && window.GlacierSnow.reduced;
  var model = null;
  var token = '';
  var busy = false;
  var drag = null;
  var pollTimer = 0;
  var typeTimer = 0;
  var round2Seen = false;

  var plaque = document.getElementById('plaque');
  var fog = document.getElementById('fog');
  var defBody = document.getElementById('def-body');
  var card = document.getElementById('card');
  var stamp = document.getElementById('stamp');
  var toast = document.getElementById('toast');

  function $(id) { return document.getElementById(id); }

  function tokenFromPath() {
    var parts = location.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'p' || parts.length !== 2) return '';
    return parts[1];
  }

  // A request that never answers used to leave busy=true forever: the card had
  // already flown off, every later swipe was ignored, and nothing was shown.
  // Give every call a deadline so the normal error paths (resync + toast) run.
  var REQUEST_TIMEOUT_MS = 8000;

  function api(path, options) {
    var headers = { Authorization: 'Bearer ' + token };
    if (options && options.body) headers['Content-Type'] = 'application/json';
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, REQUEST_TIMEOUT_MS) : 0;
    return fetch(path, {
      method: options && options.method ? options.method : 'GET',
      headers: headers,
      body: options && options.body ? JSON.stringify(options.body) : undefined,
      signal: ctl ? ctl.signal : undefined,
    }).then(function (res) {
      if (res.status === 404) {
        var missing = new Error('missing');
        missing.status = 404;
        throw missing;
      }
      return res.text().then(function (text) {
        var data = text ? JSON.parse(text) : null;
        if (!res.ok) {
          var err = new Error('bad');
          err.status = res.status;
          err.body = data;
          throw err;
        }
        return data;
      });
    }).then(function (data) {
      clearTimeout(timer);
      return data;
    }, function (err) {
      clearTimeout(timer);
      if (err && err.name === 'AbortError') {
        var late = new Error('timeout');
        late.status = 0;
        late.timeout = true;
        throw late;
      }
      throw err;
    });
  }

  function showToast(message) {
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(showToast._t);
    showToast._t = setTimeout(function () { toast.hidden = true; }, 3200);
  }

  function setScreen(name) {
    ['loading', 'bad', 'offline', 'start', 'round2', 'play', 'result', 'team', 'ai', 'who', 'pin'].forEach(function (id) {
      var node = $('screen-' + id);
      if (node) node.hidden = id !== name;
    });
    if (name !== 'ai') {
      clearTimeout(aiTimer);
      stopHoldLines();
    }
    document.body.dataset.screen = name;
    document.body.dataset.ready = '1';
    syncReplay();
    syncSwitch();
  }

  function clarityFor(answered, weather) {
    if (weather === 'clear') return 1;
    if (weather === 'whiteout') return 0;
    if (weather === 'holding') return 0.12;
    var total = (model && model.total) || 30;
    var t = answered / total;
    return Math.pow(t, 1.15) * 0.82;
  }

  function setWeather(mode, answered) {
    document.body.dataset.weather = mode;
    var clarity = clarityFor(answered || 0, mode);
    window.GlacierSnow.setClarity(clarity);
    if (mode === 'whiteout') {
      plaque.hidden = false;
      sizeFog();
    } else if (mode === 'clear') {
      plaque.hidden = false;
      fog.hidden = true;
      plaque.classList.add('rise');
    } else {
      plaque.hidden = true;
      fog.hidden = true;
      plaque.classList.remove('rise');
    }
  }

  function sizeFog() {
    if (document.body.dataset.weather !== 'whiteout' || plaque.hidden) {
      fog.hidden = true;
      return;
    }
    fog.hidden = false;
    var page = document.querySelector('.page');
    var bottom = plaque.getBoundingClientRect().bottom - page.getBoundingClientRect().top;
    fog.style.height = Math.max(0, bottom + 10) + 'px';
  }

  function typeText(text) {
    clearTimeout(typeTimer);
    defBody.dataset.reveal = 'typing';
    if (reduced) {
      defBody.textContent = text;
      defBody.dataset.reveal = 'done';
      return;
    }
    defBody.textContent = '';
    var i = 0;
    function step() {
      i += 1;
      defBody.textContent = text.slice(0, i);
      if (i < text.length) typeTimer = setTimeout(step, 16);
      else defBody.dataset.reveal = 'done';
    }
    typeTimer = setTimeout(step, 680);
  }

  function showDefinition(line, animate) {
    plaque.hidden = false;
    if (!animate || reduced) {
      defBody.textContent = line;
      defBody.dataset.reveal = 'done';
      return;
    }
    typeText(line);
  }

  function avatar(id, initials) {
    var node = document.createElement('span');
    node.className = 'avatar ' + id;
    node.textContent = initials;
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function renderRoster() {
    var root = $('roster');
    clearNode(root);
    model.roster.forEach(function (person) {
      var row = document.createElement('div');
      row.className = 'who' + (person.you ? ' you' : '');
      row.appendChild(avatar(person.id, person.initials));
      var name = document.createElement('div');
      var strong = document.createElement('div');
      strong.className = 'name';
      strong.textContent = person.name;
      name.appendChild(strong);
      if (person.you) {
        var tag = document.createElement('span');
        tag.className = 'you-tag';
        tag.textContent = 'You';
        name.appendChild(tag);
      }
      row.appendChild(name);
      var pill = document.createElement('span');
      pill.className = 'pill' + (person.finished ? ' done' : '');
      pill.textContent = person.finished ? 'Finished' : (person.started ? 'Playing' : 'Not yet');
      row.appendChild(pill);
      root.appendChild(row);
    });
  }

  function optionClass(name) {
    if (name.length > 36) return 'opt xlong';
    if (name.length > 20) return 'opt long';
    return 'opt';
  }

  function renderDashes(index, total) {
    var root = $('dashes');
    clearNode(root);
    var n = total || 30;
    for (var i = 1; i <= n; i++) {
      var mark = document.createElement('i');
      if (i < index) mark.className = 'on';
      else if (i === index) mark.className = 'now';
      root.appendChild(mark);
    }
  }

  function setNote(id, text) {
    var node = $(id);
    if (!text) {
      node.hidden = true;
      node.textContent = '';
      return;
    }
    node.hidden = false;
    node.textContent = text;
  }

  function fillCard(info) {
    $('round-label').textContent = 'Round ' + info.round;
    $('count-label').textContent = info.index + '/' + info.of;
    $('who-label').textContent = model.you.name;
    $('card-no-left').textContent = 'Card #' + info.number;
    $('card-no-right').textContent = 'Card #' + info.number;
    $('opt-left').textContent = info.left;
    $('opt-left').className = optionClass(info.left);
    $('opt-right').textContent = info.right;
    $('opt-right').className = optionClass(info.right);
    setNote('note-left', info.leftNote);
    setNote('note-right', info.rightNote);
    var label = 'Left, ' + info.left + '. Right, ' + info.right + '.';
    card.setAttribute('aria-label', label);
    document.body.dataset.card = String(info.number);
    renderDashes(info.index, info.of);
    card.style.transition = 'none';
    card.style.transform = '';
    card.style.opacity = '0';
    stamp.style.opacity = '0';
    stamp.classList.remove('on-left', 'on-right');
    card.classList.remove('lean-left', 'lean-right');
    if (reduced) {
      card.style.opacity = '1';
      return;
    }
    card.style.transform = 'translateY(14px) scale(0.985)';
    requestAnimationFrame(function () {
      card.style.transition = 'transform 240ms ease, opacity 240ms ease';
      card.style.transform = '';
      card.style.opacity = '1';
    });
  }

  // AI hold screen (test version). The model runs as a background job; the
  // client polls /api/me (each call has the normal 8 s deadline). The results
  // page stays hidden, and empty, until all five words are ready.
  var aiTimer = 0;
  var aiShownLine = '';
  var holdLineTimer = 0;
  var holdLineIndex = 0;
  var HOLD_LINES = [
    'Reading your picks…',
    'Noticing the pattern…',
    'Finding five words…',
    'Describing Glacier…',
    'Almost there…'
  ];

  function stopAiPoll() { clearTimeout(aiTimer); }
  function stopHoldLines() { clearInterval(holdLineTimer); holdLineTimer = 0; }

  function startHoldLines() {
    stopHoldLines();
    holdLineIndex = 0;
    var line = $('ai-hold-line');
    line.textContent = HOLD_LINES[0];
    line.classList.remove('is-swap');
    if (document.body.dataset.ai === 'error') return;
    holdLineTimer = setInterval(function () {
      if (document.body.dataset.screen !== 'ai' || document.body.dataset.ai === 'error') {
        stopHoldLines();
        return;
      }
      holdLineIndex = (holdLineIndex + 1) % HOLD_LINES.length;
      line.classList.remove('is-swap');
      if (!reduced) void line.offsetWidth;
      line.textContent = HOLD_LINES[holdLineIndex];
      if (!reduced) line.classList.add('is-swap');
    }, 2800);
  }

  function aiReady(info) {
    return !!(info && info.status === 'done' && info.definitionLine && Array.isArray(info.words)
      && info.words.length === 5 && info.words.every(function (item) {
        return item && item.word && item.reason;
      }));
  }

  function clearResultsDom() {
    var list = $('ai-words');
    clearNode(list);
    defBody.textContent = '';
    defBody.dataset.reveal = '';
    aiShownLine = '';
    $('screen-result').classList.remove('ai-ready');
  }

  function fillResultsDom(info) {
    var list = $('ai-words');
    clearNode(list);
    info.words.forEach(function (item, i) {
      var row = document.createElement('li');
      row.className = 'ai-row';
      var rank = document.createElement('span');
      rank.className = 'bar-rank';
      rank.textContent = '0' + (i + 1);
      var body = document.createElement('div');
      var word = document.createElement('p');
      word.className = 'bar-word';
      word.textContent = capWordClient(item.word);
      var why = document.createElement('p');
      why.className = 'ai-reason';
      why.textContent = item.reason;
      body.appendChild(word);
      body.appendChild(why);
      row.appendChild(rank);
      row.appendChild(body);
      list.appendChild(row);
    });
    defBody.textContent = info.definitionLine;
    defBody.dataset.reveal = 'done';
    aiShownLine = info.definitionLine;
    var name = model.you.name;
    var total = model.game.cards;
    $('result-meta').textContent = 'Round 1 done · ' + total + ' of ' + total + ' · ' + name + ' · AI test';
  }

  function capWordClient(word) { return word.charAt(0).toUpperCase() + word.slice(1); }

  function aiPoll() {
    stopAiPoll();
    aiTimer = setTimeout(function () {
      if (document.body.dataset.screen !== 'ai') return;
      api('/api/me').then(function (next) {
        if (document.body.dataset.screen !== 'ai') return;
        model = next;
        if (model.phase !== 'result' && model.phase !== 'roundResult') { render(); return; }
        if (aiReady(model.ai)) revealResults(model.ai);
        else showHold();
      }).catch(function () {
        if (document.body.dataset.screen === 'ai') aiPoll();
      });
    }, 1500);
  }

  function showHold() {
    var info = (model && model.ai) || { status: 'pending' };
    var status = info.status === 'error' ? 'error' : 'pending';
    document.body.dataset.ai = status;
    clearResultsDom();
    $('ai-hold-error').hidden = status !== 'error';
    if (status === 'error') {
      stopHoldLines();
      $('ai-hold-error-text').textContent = info.reason === 'timeout'
        ? 'The AI took too long to answer.'
        : 'The AI could not come up with five words this time.';
      $('ai-retry').disabled = false;
    } else {
      if (!holdLineTimer) startHoldLines();
      aiPoll();
    }
    setWeather('holding', model && model.answered);
    setScreen('ai');
  }

  // Fill the hidden results page first, then swap to it in one go.
  function revealResults(info) {
    stopAiPoll();
    stopHoldLines();
    fillResultsDom(info);
    document.body.dataset.ai = 'done';
    var sheet = $('screen-result');
    sheet.classList.remove('ai-ready');
    setWeather('clear', model.answered);
    setScreen('result');
    $('team-btn').hidden = false;
    updateTeamButton();
    syncReplay();
    poll();
    if (!reduced) {
      void sheet.offsetWidth;
      sheet.classList.add('ai-ready');
    }
  }

  function waitingCopy() {
    var names = model.roster.filter(function (person) {
      return !person.finished && !person.you;
    }).map(function (person) { return person.name; });
    if (!names.length) return '';
    if (names.length === 1) return 'Waiting for ' + names[0] + '.';
    return 'Waiting for ' + names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] + '.';
  }

  function updateTeamButton() {
    var button = $('team-btn');
    var note = $('waiting');
    if (model.allFinished) {
      button.disabled = false;
      button.textContent = '';
      button.appendChild(document.createTextNode('See team alignment '));
      var arrow = document.createElement('span');
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = '→';
      button.appendChild(arrow);
      note.hidden = true;
      return;
    }
    button.disabled = true;
    button.textContent = 'Waiting for everyone';
    note.hidden = false;
    note.textContent = waitingCopy();
  }

  function stopPoll() {
    clearTimeout(pollTimer);
  }

  var lastTeamSig = '';

  function teamSig(team) {
    if (!team) return '';
    try {
      return JSON.stringify({
        w: team.players.map(function (p) { return (p.topWords || []).map(function (word) { return word.id; }); }),
        s: team.themesStatus,
        t: (team.themes || []).map(function (theme) { return theme.label; }),
        line: team.definitionLine,
        five: team.teamFive ? [team.teamFive.status, (team.teamFive.words || []).map(function (w) { return w.id; })] : null
      });
    } catch (err) {
      return '';
    }
  }

  function pollNeeded() {
    var screen = document.body.dataset.screen;
    if (!model) return false;
    if (screen === 'team') return true;
    if (screen !== 'result') return false;
    if (!model.allFinished) return true;
    return !!(model.team && (model.team.themesStatus === 'pending' || (model.team.teamFive && model.team.teamFive.status === 'pending')));
  }

  function poll() {
    stopPoll();
    if (!pollNeeded()) return;
    pollTimer = setTimeout(function () {
      api('/api/me').then(function (next) {
        model = next;
        var screen = document.body.dataset.screen;
        if (screen === 'result') {
          updateTeamButton();
        } else if (screen === 'team') {
          if (model.allFinished && model.team) {
            var sig = teamSig(model.team);
            if (sig && sig !== lastTeamSig) showTeam();
          } else {
            showResult();
            return;
          }
        } else {
          return;
        }
        if (pollNeeded()) poll();
      }).catch(function () {
        if (pollNeeded()) poll();
      });
    }, 3000);
  }

  function shareOf(id) {
    var team = model.team;
    if (team.sharedAll.some(function (word) { return word.id === id; })) return 3;
    if (team.sharedTwo.some(function (word) { return word.id === id; })) return 2;
    return 1;
  }

  function faces(ids) {
    var wrap = document.createElement('div');
    wrap.className = 'faces';
    model.roster.forEach(function (person) {
      if (ids.indexOf(person.id) === -1) return;
      wrap.appendChild(avatar(person.id, person.initials));
    });
    return wrap;
  }

  // Team Five: five new words for the team as one, made in the background.
  // Pending and unavailable states are plain text; never a raw error.
  function teamFiveSection(team) {
    var five = team.teamFive || { status: 'pending' };
    var wrap = document.createElement('section');
    wrap.className = 'team-five';
    wrap.dataset.status = five.status;
    var head = document.createElement('p');
    head.className = 'group-label';
    var name = document.createElement('span');
    name.textContent = 'Team Five';
    head.appendChild(name);
    var sub = document.createElement('span');
    sub.textContent = 'all three, as one';
    head.appendChild(sub);
    wrap.appendChild(head);
    if (five.status === 'done' && five.words && five.words.length) {
      var list = document.createElement('ol');
      list.className = 'five-list';
      five.words.forEach(function (word) {
        var li = document.createElement('li');
        var w = document.createElement('h3');
        w.textContent = word.word;
        li.appendChild(w);
        if (word.reason) {
          var why = document.createElement('p');
          why.className = 'why';
          why.textContent = word.reason;
          li.appendChild(why);
        }
        list.appendChild(li);
      });
      wrap.appendChild(list);
    } else {
      var note = document.createElement('p');
      note.className = 'fine five-note';
      note.textContent = five.status === 'pending' ? 'Working on the team\u2019s five\u2026' : 'Team words unavailable right now.';
      wrap.appendChild(note);
    }
    return wrap;
  }

  function renderWords(root) {
    clearNode(root);
    var team = model.team;
    var mobile = document.createElement('div');
    mobile.className = 'mobile-words';

    var legend = document.createElement('div');
    legend.className = 'legend';
    [['d3', 'All three'], ['d2', 'Two'], ['d1', 'One']].forEach(function (item) {
      var span = document.createElement('span');
      var mark = document.createElement('i');
      mark.className = item[0];
      span.appendChild(mark);
      span.appendChild(document.createTextNode(item[1]));
      legend.appendChild(span);
    });
    mobile.appendChild(legend);

    var label = document.createElement('p');
    label.className = 'group-label';
    label.textContent = "Each person's five";
    mobile.appendChild(label);

    var people = document.createElement('div');
    people.className = 'people';
    team.players.forEach(function (person) {
      var card = document.createElement('article');
      card.className = 'person';
      var head = document.createElement('header');
      head.appendChild(avatar(person.id, person.initials));
      head.appendChild(document.createTextNode(person.name));
      card.appendChild(head);
      var list = document.createElement('ul');
      person.topWords.forEach(function (word) {
        var li = document.createElement('li');
        var line = document.createElement('div');
        line.className = 'word-line';
        var dot = document.createElement('i');
        dot.className = 'dot s' + shareOf(word.id);
        line.appendChild(dot);
        line.appendChild(document.createTextNode(word.word));
        li.appendChild(line);
        if (word.reason) {
          var why = document.createElement('p');
          why.className = 'why';
          why.textContent = word.reason;
          li.appendChild(why);
        }
        list.appendChild(li);
      });
      card.appendChild(list);
      people.appendChild(card);
    });
    mobile.appendChild(people);
    mobile.appendChild(teamFiveSection(team));

    function group(title, words, kind) {
      if (!words.length) return;
      var heading = document.createElement('p');
      heading.className = 'group-label';
      var name = document.createElement('span');
      name.textContent = title;
      var count = document.createElement('span');
      count.textContent = words.length + (words.length === 1 ? ' word' : ' words');
      heading.appendChild(name);
      heading.appendChild(count);
      mobile.appendChild(heading);
      var grid = document.createElement('div');
      grid.className = kind === 'all' ? 'ink-grid' : (kind === 'one' ? 'solo-grid' : '');
      words.forEach(function (word) {
        if (kind === 'all') {
          var tile = document.createElement('article');
          tile.className = 'ink-word';
          var h = document.createElement('h3');
          h.textContent = word.word;
          tile.appendChild(h);
          tile.appendChild(faces(word.who));
          grid.appendChild(tile);
        } else if (kind === 'two') {
          var row = document.createElement('div');
          row.className = 'pair';
          var w = document.createElement('p');
          w.className = 'word';
          w.textContent = word.word;
          row.appendChild(w);
          row.appendChild(faces(word.who));
          grid.appendChild(row);
        } else {
          var solo = document.createElement('div');
          solo.className = 'solo';
          var sw = document.createElement('p');
          sw.className = 'word';
          sw.textContent = word.word;
          solo.appendChild(sw);
          solo.appendChild(faces(word.who));
          grid.appendChild(solo);
        }
      });
      mobile.appendChild(grid);
    }

    if (team.themesStatus === 'pending') {
      var pending = document.createElement('p');
      pending.className = 'fine theme-pending';
      pending.textContent = 'Checking for related themes…';
      mobile.appendChild(pending);
    }
    if (team.themesStatus === 'done' && team.themes && team.themes.length) {
      var themeHead = document.createElement('p');
      themeHead.className = 'group-label';
      var themeName = document.createElement('span');
      themeName.textContent = 'Shared themes';
      var themeCount = document.createElement('span');
      themeCount.textContent = team.themes.length === 1 ? '1 theme' : team.themes.length + ' themes';
      themeHead.appendChild(themeName);
      themeHead.appendChild(themeCount);
      mobile.appendChild(themeHead);
      var themeGrid = document.createElement('div');
      themeGrid.className = 'theme-grid';
      team.themes.forEach(function (theme) {
        var tile = document.createElement('article');
        tile.className = 'theme-card';
        var h = document.createElement('h3');
        h.textContent = theme.label;
        tile.appendChild(h);
        var bits = document.createElement('p');
        bits.className = 'theme-words';
        bits.textContent = (theme.members || []).map(function (m) { return m.word; }).filter(function (word, i, all) {
          return all.indexOf(word) === i;
        }).join(' · ');
        tile.appendChild(bits);
        tile.appendChild(faces(theme.who || []));
        themeGrid.appendChild(tile);
      });
      mobile.appendChild(themeGrid);
    }

    group('Shared by all three', team.sharedAll, 'all');
    group('Shared by two', team.sharedTwo, 'two');
    group('Only one person', team.onlyOne, 'one');
    root.appendChild(mobile);

    var desktop = document.createElement('div');
    desktop.className = 'desktop-matrix';
    var table = document.createElement('table');
    table.className = 'matrix';
    var thead = document.createElement('thead');
    var hr = document.createElement('tr');
    var corner = document.createElement('th');
    corner.textContent = 'Word alignment';
    hr.appendChild(corner);
    team.players.forEach(function (person) {
      var th = document.createElement('th');
      th.className = 'who-head';
      th.appendChild(avatar(person.id, person.initials));
      th.appendChild(document.createTextNode(' ' + person.name));
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);
    var tbody = document.createElement('tbody');

    function addGroup(title, words) {
      if (!words.length) return;
      var tr = document.createElement('tr');
      tr.className = 'group-row';
      var td = document.createElement('td');
      td.colSpan = 4;
      td.textContent = title + ' · ' + words.length;
      tr.appendChild(td);
      tbody.appendChild(tr);
      words.forEach(function (word) {
        var row = document.createElement('tr');
        var th = document.createElement('th');
        th.className = 'matrix-word';
        th.textContent = word.word;
        row.appendChild(th);
        team.players.forEach(function (person) {
          var cell = document.createElement('td');
          var rank = word.ranks[person.id];
          var badge = document.createElement('span');
          if (rank) {
            badge.className = 'rank ' + person.id;
            badge.textContent = String(rank);
          } else {
            badge.className = 'rank empty';
          }
          cell.appendChild(badge);
          row.appendChild(cell);
        });
        tbody.appendChild(row);
      });
    }
    addGroup('Shared by all three', team.sharedAll);
    addGroup('Shared by two', team.sharedTwo);
    addGroup('Only one person', team.onlyOne);
    table.appendChild(tbody);
    desktop.appendChild(table);
    if (team.themesStatus === 'done' && team.themes && team.themes.length) {
      var deskThemes = document.createElement('div');
      deskThemes.className = 'theme-grid desktop-themes';
      team.themes.forEach(function (theme) {
        var tile = document.createElement('article');
        tile.className = 'theme-card';
        var h = document.createElement('h3');
        h.textContent = theme.label;
        tile.appendChild(h);
        var bits = document.createElement('p');
        bits.className = 'theme-words';
        bits.textContent = (theme.members || []).map(function (m) { return m.word; }).filter(function (word, i, all) {
          return all.indexOf(word) === i;
        }).join(' · ');
        tile.appendChild(bits);
        tile.appendChild(faces(theme.who || []));
        deskThemes.appendChild(tile);
      });
      desktop.insertBefore(deskThemes, table);
    }
    desktop.insertBefore(teamFiveSection(team), desktop.firstChild);
    root.appendChild(desktop);
  }

  function renderCards(root) {
    clearNode(root);
    var team = model.team;
    function block(title, detail, cards) {
      var wrap = document.createElement('section');
      wrap.className = 'agree-block';
      var heading = document.createElement('p');
      heading.className = 'group-label';
      var name = document.createElement('span');
      name.textContent = title;
      var extra = document.createElement('span');
      extra.textContent = detail;
      heading.appendChild(name);
      heading.appendChild(extra);
      wrap.appendChild(heading);
      if (!cards.length) {
        var empty = document.createElement('p');
        empty.className = 'fine';
        empty.textContent = 'None.';
        wrap.appendChild(empty);
      }
      cards.forEach(function (item) {
        var article = document.createElement('article');
        article.className = 'card-result';
        var top = document.createElement('div');
        top.className = 'topline';
        var leftMeta = document.createElement('span');
        leftMeta.textContent = '#' + item.number + ' · Round ' + item.round + ' · ' + item.index + '/' + item.of;
        var score = document.createElement('span');
        var leftN = item.left.players.length;
        var rightN = item.right.players.length;
        var hi = Math.max(leftN, rightN);
        var lo = Math.min(leftN, rightN);
        score.textContent = hi + ' – ' + lo;
        top.appendChild(leftMeta);
        top.appendChild(score);
        article.appendChild(top);
        var mini = document.createElement('div');
        mini.className = 'mini';
        ['left', 'right'].forEach(function (side) {
          var cell = document.createElement('div');
          var chosen = item[side].players.length > 0;
          cell.className = 'side' + (chosen ? ' chosen' : ' quiet');
          var nm = document.createElement('div');
          nm.className = 'name';
          nm.textContent = item[side].name;
          cell.appendChild(nm);
          if (chosen) cell.appendChild(faces(item[side].players));
          mini.appendChild(cell);
        });
        article.appendChild(mini);
        wrap.appendChild(article);
      });
      root.appendChild(wrap);
    }
    block('Biggest agreements', '3 of 3 chose the same', team.agreements);
    block('Biggest splits', '2 vs 1', team.splits);
  }

  function showTeam() {
    if (!model || !model.allFinished || !model.team) return;
    setWeather('clear', model.total || model.answered);
    showDefinition(model.team.definitionLine, true);
    var game = model.game;
    $('team-meta').textContent = game.rounds === 1
      ? 'All three finished · ' + game.cards + ' cards each'
      : 'All three finished · ' + game.cards + ' cards each · both rounds';
    renderWords($('pane-words'));
    renderCards($('pane-cards'));
    lastTeamSig = teamSig(model.team);
    setScreen('team');
    if (location.hash !== '#team') history.replaceState(null, '', location.pathname + '#team');
    sizeFog();
    syncReplay();
    poll();
  }

  function applyCopy() {
    if (!model || !model.game) return;
    var game = model.game;
    var lede = $('lede');
    if (game.rounds === 1) {
      lede.textContent = 'One round of ' + game.cards + ' cards. Each card puts two things side by side: swipe toward the one that feels more like Glacier. Trust your gut.';
    } else {
      lede.textContent = 'Two rounds of 30 cards. Each card puts two things side by side: swipe toward the one that feels more like Glacier. Trust your gut.';
    }
    $('stat-rounds').textContent = String(game.rounds);
    $('stat-cards').textContent = String(game.cards);
    $('stat-round-word').textContent = game.rounds === 1 ? 'Round' : 'Rounds';
  }

  function showResult() {
    $('continue-round').hidden = true;
    stopPoll();
    if (aiReady(model && model.ai)) revealResults(model.ai);
    else {
      $('team-btn').hidden = true;
      $('waiting').hidden = true;
      showHold();
    }
  }

  function syncReplay() {
    var allowed = !!(model && model.canReset);
    var screen = document.body.dataset.screen;
    $('play-again').hidden = !(allowed && screen === 'result');
    $('play-again-team').hidden = !(allowed && screen === 'team');
    if (!allowed || (screen !== 'result' && screen !== 'team')) $('replay-sheet').hidden = true;
  }

  function showPlay() {
    stopPoll();
    setWeather('play', model.answered);
    if (model.card) fillCard(model.card);
    setScreen('play');
    syncReplay();
  }

  function render() {
    if (!model) return;
    applyCopy();
    if (model.phase === 'roundResult') {
      showResult();
      return;
    }
    if (model.phase === 'result') {
      if (location.hash === '#team' && model.allFinished && model.team) showTeam();
      else showResult();
      return;
    }
    if (model.phase === 'round2' && !round2Seen) {
      setWeather('play', model.answered);
      setScreen('round2');
      return;
    }
    if (model.phase === 'start') {
      setWeather('whiteout', 0);
      showDefinition(FIXED, false);
      renderRoster();
      setScreen('start');
      sizeFog();
      syncReplay();
      return;
    }
    showPlay();
  }

  function resetDragVisual() {
    drag = null;
    card.style.transition = reduced ? 'none' : 'transform 180ms ease';
    card.style.transform = '';
    stamp.style.opacity = '0';
    stamp.classList.remove('on-left', 'on-right');
    card.classList.remove('lean-left', 'lean-right');
  }

  function choose(side) {
    if (busy || document.body.dataset.screen !== 'play' || !model || !model.card) return;
    if (side !== 'left' && side !== 'right') return;
    busy = true;
    var cardNumber = model.card.number;
    $('choose-left').disabled = true;
    $('choose-right').disabled = true;
    var fly = reduced ? Promise.resolve() : new Promise(function (resolve) {
      card.style.transition = 'transform 220ms ease';
      var dir = side === 'left' ? -1 : 1;
      card.style.transform = 'translateX(' + (dir * 115) + '%) rotate(' + (dir * 10) + 'deg)';
      setTimeout(resolve, 210);
    });
    Promise.all([
      fly,
      api('/api/pick', { method: 'POST', body: { card: cardNumber, side: side } }),
    ]).then(function (results) {
      model = results[1];
      round2Seen = false;
      render();
    }).catch(function (err) {
      resetDragVisual();
      if (err.status === 404) {
        setScreen('bad');
        return;
      }
      api('/api/me').then(function (fresh) {
        model = fresh;
        render();
        if (!fresh.card || fresh.card.number === cardNumber) {
          showToast('Could not save that pick. Try again.');
        }
      }).catch(function () {
        showToast('Could not save that pick. Try again.');
      });
    }).then(function () {
      busy = false;
      $('choose-left').disabled = false;
      $('choose-right').disabled = false;
    });
  }

  function pointSide(clientX, rect) {
    if (typeof clientX !== 'number' || !isFinite(clientX)) return null;
    if (clientX < rect.left - 2 || clientX > rect.right + 2) return null;
    return clientX < rect.left + rect.width / 2 ? 'left' : 'right';
  }

  function sideFromTarget(target) {
    var half = target && target.closest ? target.closest('.half') : null;
    return half ? half.getAttribute('data-side') : null;
  }

  // A press that drifts a little used to be thrown away (more than 8px, short
  // of a full swipe). On a phone that is a normal tap, and a leftward one is
  // also what the browser may cancel. Commit the side instead.
  function finishDrag(event, cancelled) {
    if (!drag || event.pointerId !== drag.id || drag.done) return;
    drag.done = true;
    var dx = drag.dx || 0;
    var rect = drag.rect;
    var startSide = drag.startSide;
    drag = null;
    var threshold = Math.max(64, rect.width * 0.18);
    var side = null;
    if (Math.abs(dx) >= threshold || (cancelled && Math.abs(dx) >= 20)) {
      side = dx < 0 ? 'left' : 'right';
    } else {
      side = pointSide(event.clientX, rect) || startSide;
    }
    if (!side) resetDragVisual();
    else choose(side);
  }

  card.addEventListener('pointerdown', function (event) {
    if (busy || document.body.dataset.screen !== 'play') return;
    if (event.button !== undefined && event.button !== 0) return;
    var rect = card.getBoundingClientRect();
    drag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      rect: rect,
      dx: 0,
      done: false,
      startSide: sideFromTarget(event.target) || pointSide(event.clientX, rect),
    };
    try { card.setPointerCapture(event.pointerId); } catch (err) {}
  });

  card.addEventListener('pointermove', function (event) {
    if (!drag || event.pointerId !== drag.id || drag.done) return;
    var dx = event.clientX - drag.x;
    var rot = Math.max(-8, Math.min(8, dx / 20));
    card.style.transition = 'none';
    card.style.transform = 'translateX(' + dx + 'px) rotate(' + rot + 'deg)';
    var side = dx < 0 ? 'left' : 'right';
    var mag = Math.abs(dx);
    stamp.style.opacity = String(Math.max(0, Math.min(1, (mag - 20) / 64)));
    stamp.classList.toggle('on-left', side === 'left' && mag > 16);
    stamp.classList.toggle('on-right', side === 'right' && mag > 16);
    card.classList.toggle('lean-left', dx < -10);
    card.classList.toggle('lean-right', dx > 10);
    drag.dx = dx;
  });

  card.addEventListener('pointerup', function (event) { finishDrag(event, false); });
  card.addEventListener('pointercancel', function (event) { finishDrag(event, true); });

  $('choose-left').addEventListener('click', function () { choose('left'); });
  $('choose-right').addEventListener('click', function () { choose('right'); });
  window.addEventListener('keydown', function (event) {
    if (event.repeat) return;
    if (document.body.dataset.screen !== 'play') return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      choose('left');
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      choose('right');
    }
  });

  $('start-round1').addEventListener('click', function () {
    round2Seen = false;
    showPlay();
  });
  $('start-round2').addEventListener('click', function () {
    round2Seen = true;
    showPlay();
  });
  $('team-btn').addEventListener('click', function () {
    if (model && model.allFinished) showTeam();
  });
  function openReplay() { $('replay-sheet').hidden = false; }
  $('play-again').addEventListener('click', openReplay);
  $('play-again-team').addEventListener('click', openReplay);
  $('replay-no').addEventListener('click', function () { $('replay-sheet').hidden = true; });
  function startedOver() { location.replace(location.pathname); }
  function replayFailed(message) {
    $('replay-yes').disabled = false;
    showToast(message);
  }
  $('replay-yes').addEventListener('click', function () {
    $('replay-yes').disabled = true;
    api('/api/reset-me', { method: 'POST', body: {} }).then(startedOver).catch(function (err) {
      if (err.status === 403) {
        replayFailed('Play again is not available on this link.');
        return;
      }
      // The reset may have landed even though the reply did not. Ask the server
      // before offering a retry, so a second tap does not add an empty history entry.
      api('/api/me').then(function (fresh) {
        if (fresh && fresh.answered === 0) startedOver();
        else replayFailed('Could not start over. Try again.');
      }).catch(function () {
        replayFailed('Could not start over. Try again.');
      });
    });
  });
  $('ai-retry').addEventListener('click', function () {
    $('ai-retry').disabled = true;
    api('/api/ai-retry', { method: 'POST', body: {} }).then(function (next) {
      model = next;
      if (aiReady(model.ai)) revealResults(model.ai);
      else showHold();
    }).catch(function () {
      $('ai-retry').disabled = false;
      showToast('Could not reach the game. Try again.');
    });
  });
  $('continue-round').addEventListener('click', function () {
    if (busy) return;
    busy = true;
    api('/api/continue', { method: 'POST', body: {} }).then(function (next) {
      model = next;
      render();
    }).catch(function () {
      showToast('Could not open the next round. Try again.');
    }).then(function () {
      busy = false;
    });
  });
  $('tab-words').addEventListener('click', function () {
    $('tab-words').classList.add('on');
    $('tab-words').setAttribute('aria-selected', 'true');
    $('tab-cards').classList.remove('on');
    $('tab-cards').setAttribute('aria-selected', 'false');
    $('pane-words').hidden = false;
    $('pane-cards').hidden = true;
  });
  $('tab-cards').addEventListener('click', function () {
    $('tab-cards').classList.add('on');
    $('tab-cards').setAttribute('aria-selected', 'true');
    $('tab-words').classList.remove('on');
    $('tab-words').setAttribute('aria-selected', 'false');
    $('pane-cards').hidden = false;
    $('pane-words').hidden = true;
  });

function showBlocked(which) {
    setWeather('whiteout', 0);
    plaque.hidden = true;
    fog.hidden = true;
    setScreen(which);
  }

  window.addEventListener('resize', sizeFog);
  var mark = document.querySelector('.wordmark');
  if (mark) mark.addEventListener('load', sizeFog);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(sizeFog);

  var SESSION_KEY = 'glacier-align-ai-session';
  var whoPlayers = [];
  var pinTarget = null;
  var pinDigits = '';
  var pinBusy = false;

  function isSharedEntry() {
    var parts = location.pathname.split('/').filter(Boolean);
    return parts.length === 0 || (parts.length === 1 && (parts[0] === 'play' || parts[0] === 'index.html'));
  }

  function readSession() {
    try {
      var data = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (data && typeof data.token === 'string' && data.token.length >= 22) return data;
    } catch (err) {}
    return null;
  }

  function writeSession(data) {
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ token: data.token, id: data.id, name: data.name }));
    } catch (err) {}
  }

  function clearSession() {
    try { localStorage.removeItem(SESSION_KEY); } catch (err) {}
  }

  function syncSwitch() {
    var btn = $('switch-player');
    if (!btn) return;
    var screen = document.body.dataset.screen;
    var hide = !isSharedEntry() || !token || screen === 'who' || screen === 'pin' || screen === 'loading' || screen === 'bad' || screen === 'offline';
    btn.hidden = hide;
  }

  function publicApi(path, options) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, REQUEST_TIMEOUT_MS) : 0;
    var headers = {};
    if (options && options.body) headers['Content-Type'] = 'application/json';
    return fetch(path, {
      method: options && options.method ? options.method : 'GET',
      headers: headers,
      body: options && options.body ? JSON.stringify(options.body) : undefined,
      signal: ctl ? ctl.signal : undefined,
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = text ? JSON.parse(text) : null;
        clearTimeout(timer);
        if (!res.ok) {
          var err = new Error('bad');
          err.status = res.status;
          err.body = data;
          throw err;
        }
        return data;
      });
    }).then(function (data) {
      clearTimeout(timer);
      return data;
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  function startGame() {
    setScreen('loading');
    window.GlacierSnow.setClarity(0);
    api('/api/me').then(function (data) {
      model = data;
      render();
    }).catch(function (err) {
      if (isSharedEntry()) {
        clearSession();
        token = '';
        showWho();
        return;
      }
      showBlocked(err.status === 404 ? 'bad' : 'offline');
    });
  }

  function showWho() {
    stopAiPoll();
    stopHoldLines();
    stopPoll();
    token = '';
    model = null;
    pinTarget = null;
    pinDigits = '';
    setWeather('whiteout', 0);
    if (plaque) plaque.hidden = true;
    if (fog) fog.hidden = true;
    setScreen('who');
    window.GlacierSnow.setClarity(0);
    var list = $('who-list');
    function draw(players) {
      clearNode(list);
      players.forEach(function (person) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn who-btn';
        btn.textContent = person.name;
        btn.addEventListener('click', function () { showPin(person); });
        list.appendChild(btn);
      });
    }
    if (whoPlayers.length) draw(whoPlayers);
    else {
      publicApi('/api/players').then(function (data) {
        whoPlayers = (data && data.players) || [];
        draw(whoPlayers);
      }).catch(function () {
        showToast('Could not load names. Reload this page.');
      });
    }
  }

  function renderPinDots() {
    var dots = $('pin-dots').children;
    for (var i = 0; i < 4; i++) dots[i].classList.toggle('on', i < pinDigits.length);
    $('pin-input').value = pinDigits;
  }

  function setPinMessage(text, kind) {
    var node = $('pin-msg');
    if (!text) {
      node.hidden = true;
      node.textContent = '';
      node.removeAttribute('data-kind');
      return;
    }
    node.hidden = false;
    node.textContent = text;
    node.setAttribute('data-kind', kind || 'error');
  }

  function setPadDisabled(on) {
    Array.prototype.forEach.call($('pin-pad').querySelectorAll('button'), function (btn) {
      btn.disabled = !!on;
    });
  }

  function showPin(person) {
    pinTarget = person;
    pinDigits = '';
    pinBusy = false;
    setPinMessage('');
    setPadDisabled(false);
    $('pin-title').textContent = 'Hi, ' + person.name + '.';
    $('pin-lede').textContent = 'Enter your 4-digit PIN.';
    renderPinDots();
    setWeather('whiteout', 0);
    if (plaque) plaque.hidden = true;
    setScreen('pin');
    window.GlacierSnow.setClarity(0);
  }

  function lockMessage(seconds) {
    var mins = Math.max(1, Math.ceil((seconds || 0) / 60));
    if ((seconds || 0) < 60) return 'Too many tries. Try again in ' + Math.max(1, seconds) + ' seconds.';
    return 'Too many tries. Try again in ' + mins + ' minute' + (mins === 1 ? '' : 's') + '.';
  }

  function submitPin() {
    if (pinBusy || !pinTarget) return;
    if (pinDigits.length !== 4) {
      setPinMessage('Enter all four digits.');
      return;
    }
    pinBusy = true;
    setPadDisabled(true);
    publicApi('/api/enter', { method: 'POST', body: { id: pinTarget.id, pin: pinDigits } }).then(function (data) {
      pinDigits = '';
      renderPinDots();
      writeSession(data);
      token = data.token;
      startGame();
    }).catch(function (err) {
      pinBusy = false;
      pinDigits = '';
      renderPinDots();
      var body = err && err.body;
      if (err && err.status === 429 && body && body.error === 'locked') {
        setPinMessage(lockMessage(body.retryAfter), 'lock');
        setPadDisabled(true);
        return;
      }
      setPadDisabled(false);
      if (err && err.status === 401) setPinMessage('Wrong PIN');
      else setPinMessage('Could not check that PIN. Try again.');
    });
  }

  function typePin(key) {
    if (pinBusy) return;
    if (key === 'del') {
      pinDigits = pinDigits.slice(0, -1);
      setPinMessage('');
      renderPinDots();
      return;
    }
    if (key === 'go') {
      submitPin();
      return;
    }
    if (!/^\d$/.test(key) || pinDigits.length >= 4) return;
    pinDigits += key;
    setPinMessage('');
    renderPinDots();
    if (pinDigits.length === 4) submitPin();
  }

  $('pin-pad').addEventListener('click', function (event) {
    var btn = event.target.closest('button');
    if (!btn || !btn.getAttribute('data-k')) return;
    typePin(btn.getAttribute('data-k'));
  });
  $('pin-input').addEventListener('input', function () {
    var next = $('pin-input').value.replace(/\D/g, '').slice(0, 4);
    if (pinBusy) {
      $('pin-input').value = pinDigits;
      return;
    }
    pinDigits = next;
    renderPinDots();
    if (pinDigits.length === 4) submitPin();
  });
  $('pin-dots').addEventListener('click', function () { $('pin-input').focus(); });
  $('pin-back').addEventListener('click', function () {
    pinDigits = '';
    pinTarget = null;
    showWho();
  });
  $('switch-player').addEventListener('click', function () {
    clearSession();
    token = '';
    model = null;
    stopAiPoll();
    stopHoldLines();
    stopPoll();
    showWho();
  });

  if (tokenFromPath()) {
    token = tokenFromPath();
    startGame();
  } else if (isSharedEntry()) {
    var existing = readSession();
    if (existing) {
      token = existing.token;
      startGame();
    } else {
      showWho();
    }
  } else {
    showBlocked('bad');
  }
})();
