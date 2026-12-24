(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const cfg = window.HDY_CONFIG || {};

  const PLACEHOLDER = "COLE_AQUI";
  const configured =
    !!cfg.SUPABASE_URL &&
    !!cfg.SUPABASE_ANON_KEY &&
    !cfg.SUPABASE_URL.includes(PLACEHOLDER) &&
    !cfg.SUPABASE_ANON_KEY.includes(PLACEHOLDER) &&
    /^https?:\/\//.test(cfg.SUPABASE_URL);

  let client = null;
  let currentUser = null;
  let profile = null;
  let replyId = null;
  let toastTimer = null;
  let busy = false;

  /* ---------- Toast ---------- */
  function toast(msg) {
    const el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2400);
  }

  /* ---------- Helpers ---------- */
  function cleanHandle(v) {
    return String(v || "").trim().toLowerCase();
  }

  function profileUrl(handle) {
    return location.origin + location.pathname + "#" + encodeURIComponent(handle);
  }

  function openWhatsApp(text) {
    location.href = "https://wa.me/?text=" + encodeURIComponent(text);
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Link copiado!");
    } catch {
      const t = document.createElement("textarea");
      t.value = text;
      t.setAttribute("readonly", "");
      t.style.position = "fixed";
      t.style.opacity = "0";
      document.body.append(t);
      t.select();
      try {
        document.execCommand("copy");
        toast("Link copiado!");
      } catch {
        toast("Não foi possível copiar.");
      } finally {
        t.remove();
      }
    }
  }

  function escapeHTML(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[c]));
  }

  function showOwner(on) {
    $("authPanel").hidden = on;
    $("appPanel").hidden = !on;
  }

  function showSender(on) {
    $("sendPanel").hidden = !on;
  }

  function setBusy(el, on, labelOn, labelOff) {
    if (!el) return;
    el.disabled = on;
    if (labelOn && labelOff) el.textContent = on ? labelOn : labelOff;
  }

  function friendlyError(e) {
    const m = (e && e.message) || "Tente novamente.";
    if (/Invalid login/i.test(m)) return "E-mail ou senha incorretos.";
    if (/User already registered/i.test(m)) return "Este e-mail já tem conta. Tente entrar.";
    if (/already been registered/i.test(m)) return "Este e-mail já tem conta.";
    if (/duplicate key/i.test(m)) return "Esse nome de usuário já está em uso.";
    if (/Email not confirmed/i.test(m)) return "Confirme seu e-mail antes de entrar.";
    if (/Password should be/i.test(m)) return "Senha muito curta (mínimo 8 caracteres).";
    if (/rate limit|too many/i.test(m)) return "Muitas tentativas. Aguarde um pouco.";
    if (/network|fetch/i.test(m)) return "Sem conexão. Verifique sua internet.";
    return m;
  }

  function openDialog(dialog) {
    if (!dialog || dialog.open) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  function closeDialog(dialog) {
    if (!dialog) return;
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
  }

  /* ---------- Perfil ---------- */
  async function loadProfile() {
    const { data, error } = await client
      .from("profiles")
      .select("id,username,display_name")
      .eq("id", currentUser.id)
      .maybeSingle();
    if (error) throw error;
    profile = data;
    if (!profile) {
      $("displayName").value = "";
      $("handle").value = "";
      openDialog($("profileDialog"));
      return;
    }
    renderProfile();
    await loadMessages();
  }

  function renderProfile() {
    if (!profile) return;
    $("username").textContent = "@" + profile.username;
    $("avatar").textContent = (profile.display_name || profile.username || "?")
      .charAt(0)
      .toUpperCase();
    $("profileLink").textContent = profileUrl(profile.username);
  }

  /* ---------- Mensagens ---------- */
  async function loadMessages() {
    const inbox = $("inbox");
    inbox.setAttribute("aria-busy", "true");
    inbox.innerHTML = '<div class="panel empty">Carregando...</div>';

    const { data, error } = await client
      .from("messages")
      .select("id,body,reply,created_at")
      .eq("profile_id", currentUser.id)
      .order("created_at", { ascending: false });

    inbox.removeAttribute("aria-busy");

    if (error) {
      inbox.innerHTML =
        '<div class="panel empty">Não foi possível carregar. Confira as políticas SQL.</div>';
      throw error;
    }

    $("count").textContent = data.length;

    if (!data.length) {
      inbox.innerHTML =
        '<div class="panel empty">✉<h3>Nenhuma mensagem ainda</h3><p>Compartilhe seu link para começar a receber.</p></div>';
      return;
    }

    inbox.innerHTML = data
      .map(
        (m) => `<article class="panel message">
  <div class="messagehead"><b>✦ Remetente anônimo</b><span>${new Date(
    m.created_at
  ).toLocaleString("pt-BR")}</span></div>
  <div class="messagebody">${escapeHTML(m.body)}</div>
  ${
    m.reply
      ? `<p class="muted"><b>Sua resposta:</b> ${escapeHTML(m.reply)}</p>`
      : ""
  }
  <div class="actions">
    <button type="button" data-reply="${m.id}">Responder</button>
    <button type="button" class="danger" data-delete="${m.id}">Excluir</button>
    <button type="button" data-report="${m.id}">Denunciar</button>
  </div>
</article>`
      )
      .join("");

    inbox.querySelectorAll("[data-reply]").forEach((b) => {
      b.onclick = () => openReply(b.dataset.reply, data);
    });
    inbox.querySelectorAll("[data-delete]").forEach((b) => {
      b.onclick = () => deleteMessage(b.dataset.delete);
    });
    inbox.querySelectorAll("[data-report]").forEach((b) => {
      b.onclick = () => reportMessage(b.dataset.report);
    });
  }

  /* ---------- Ações ---------- */
  async function saveProfile(e) {
    e.preventDefault();
    if (busy) return;
    const username = cleanHandle($("handle").value);
    const display_name = $("displayName").value.trim() || username;

    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
      toast("Use 3 a 20 letras, números ou _.");
      return;
    }

    busy = true;
    const btn = e.submitter || $("profileForm").querySelector("button.primary");
    setBusy(btn, true, "Salvando...", "Salvar perfil");

    try {
      const { data, error } = await client
        .from("profiles")
        .upsert(
          { id: currentUser.id, username, display_name },
          { onConflict: "id" }
        )
        .select()
        .single();

      if (error) {
        toast(friendlyError(error));
        return;
      }

      profile = data;
      closeDialog($("profileDialog"));
      renderProfile();
      await loadMessages();
      toast("Perfil salvo!");
    } catch (err) {
      toast(friendlyError(err));
    } finally {
      busy = false;
      setBusy(btn, false, "Salvando...", "Salvar perfil");
    }
  }

  async function deleteMessage(id) {
    if (!confirm("Excluir esta mensagem?")) return;
    const { error } = await client.from("messages").delete().eq("id", id);
    if (error) {
      toast(friendlyError(error));
    } else {
      toast("Mensagem excluída.");
      await loadMessages();
    }
  }

  async function reportMessage(id) {
    const reason = prompt("Conte brevemente por que deseja denunciar esta mensagem:");
    if (!reason || !reason.trim()) return;

    const { error } = await client.from("reports").insert({
      message_id: id,
      reporter_id: currentUser.id,
      reason: reason.trim().slice(0, 300),
    });

    toast(
      error
        ? "Não foi possível registrar a denúncia."
        : "Denúncia registrada. Obrigado."
    );
  }

  /* ---------- Responder ---------- */
  function openReply(id, rows) {
    const m = rows.find((x) => x.id === id);
    if (!m) return;
    replyId = id;
    $("originalMessage").textContent = m.body;
    $("replyText").value = m.reply || "";
    openDialog($("replyDialog"));
    setTimeout(() => $("replyText").focus(), 50);
  }

  async function saveReply(e) {
    e.preventDefault();
    if (busy || !replyId) return;
    const reply = $("replyText").value.trim();
    if (!reply) {
      toast("Escreva uma resposta.");
      return;
    }

    busy = true;
    const btn = e.submitter || $("replyForm").querySelector("button.primary");
    setBusy(btn, true, "Salvando...", "Salvar resposta");

    try {
      const { error } = await client
        .from("messages")
        .update({ reply })
        .eq("id", replyId);

      if (error) {
        toast(friendlyError(error));
        return;
      }

      closeDialog($("replyDialog"));
      replyId = null;
      toast("Resposta salva!");
      await loadMessages();
    } catch (err) {
      toast(friendlyError(err));
    } finally {
      busy = false;
      setBusy(btn, false, "Salvando...", "Salvar resposta");
    }
  }

  /* ---------- Enviar ---------- */
  async function sendMessage(e) {
    e.preventDefault();
    if (busy) return;
    const body = $("messageText").value.trim();
    if (!body) {
      toast("Escreva uma mensagem.");
      return;
    }

    const handle = decodeURIComponent(location.hash.slice(1))
      .replace(/^@/, "")
      .toLowerCase();

    if (!handle) {
      toast("Link de perfil inválido.");
      return;
    }

    const last = Number(localStorage.getItem("hdy_last_send") || 0);
    const wait = 15000 - (Date.now() - last);
    if (wait > 0) {
      toast(`Aguarde ${Math.ceil(wait / 1000)}s antes de enviar novamente.`);
      return;
    }

    busy = true;
    const btn = $("sendBtn");
    setBusy(btn, true, "Enviando...", "Enviar mensagem ↗️");
    $("sendStatus").textContent = "";

    try {
      const { data: target, error: lookupError } = await client
        .from("profiles")
        .select("id")
        .eq("username", handle)
        .maybeSingle();

      if (lookupError) throw lookupError;
      if (!target) throw new Error("Perfil não encontrado.");

      const { error } = await client
        .from("messages")
        .insert({ profile_id: target.id, body });

      if (error) throw error;

      localStorage.setItem("hdy_last_send", String(Date.now()));
      $("messageText").value = "";
      $("charCount").textContent = "0/500";
      $("sendStatus").textContent = "✓ Mensagem enviada!";
      toast("Mensagem enviada!");
    } catch (err) {
      const msg = friendlyError(err);
      $("sendStatus").textContent = msg;
      toast(msg);
    } finally {
      busy = false;
      setBusy(btn, false, "Enviando...", "Enviar mensagem ↗️");
    }
  }

  /* ---------- Auth ---------- */
  function bindAuth() {
    $("authForm").onsubmit = async (e) => {
      e.preventDefault();
      if (!client) return toast("Configure o Supabase primeiro.");
      if (busy) return;

      busy = true;
      const btn = $("loginBtn");
      setBusy(btn, true, "Entrando...", "Entrar");

      try {
        const { data, error } = await client.auth.signInWithPassword({
          email: $("email").value.trim(),
          password: $("password").value,
        });
        if (error) return toast(friendlyError(error));

        currentUser = data.user;
        showOwner(true);
        try {
          await loadProfile();
        } catch (err) {
          toast(friendlyError(err));
        }
      } catch (err) {
        toast(friendlyError(err));
      } finally {
        busy = false;
        setBusy(btn, false, "Entrando...", "Entrar");
      }
    };

    $("signupBtn").onclick = async () => {
      if (!client) return toast("Configure o Supabase primeiro.");
      if (busy) return;

      busy = true;
      const btn = $("signupBtn");
      const original = btn.textContent;
      btn.disabled = true;
      btn.textContent = "Criando...";

      try {
        const { data, error } = await client.auth.signUp({
          email: $("email").value.trim(),
          password: $("password").value,
        });
        if (error) return toast(friendlyError(error));

        if (data.session) {
          currentUser = data.user;
          showOwner(true);
          openDialog($("profileDialog"));
        } else {
          toast("Conta criada! Confira seu e-mail para confirmar e depois entre.");
        }
      } catch (err) {
        toast(friendlyError(err));
      } finally {
        busy = false;
        btn.disabled = false;
        btn.textContent = original;
      }
    };
  }

  /* ---------- Bind geral ---------- */
  function bind() {
    bindAuth();

    $("profileForm").onsubmit = saveProfile;

    $("editProfile").onclick = () => {
      if (!profile) {
        openDialog($("profileDialog"));
        return;
      }
      $("displayName").value = profile.display_name || "";
      $("handle").value = profile.username || "";
      openDialog($("profileDialog"));
    };

    $("logout").onclick = async () => {
      if (!client) return;
      await client.auth.signOut();
      currentUser = null;
      profile = null;
      replyId = null;
      showOwner(false);
      toast("Você saiu da conta.");
    };

    $("refresh").onclick = () =>
      loadMessages()
        .then(() => toast("Caixa atualizada."))
        .catch((e) => toast(friendlyError(e)));

    $("copyLink").onclick = () => profile && copy(profileUrl(profile.username));

    $("shareLink").onclick = () =>
      profile &&
      openWhatsApp(
        "Me manda uma mensagem anônima no HDY CURIOSOS! ✨\n" +
          profileUrl(profile.username)
      );

    $("clearAll").onclick = async () => {
      if (!confirm("Apagar TODAS as mensagens da sua caixa?")) return;
      const { error } = await client
        .from("messages")
        .delete()
        .eq("profile_id", currentUser.id);
      if (error) toast(friendlyError(error));
      else {
        toast("Caixa limpa.");
        await loadMessages();
      }
    };

    $("sendForm").onsubmit = sendMessage;
    $("messageText").oninput = () =>
      ($("charCount").textContent = $("messageText").value.length + "/500");

    $("replyForm").onsubmit = saveReply;

    $("shareReply").onclick = () => {
      const text = $("replyText").value.trim();
      if (text) openWhatsApp("Minha resposta no HDY CURIOSOS 💜\n\n" + text);
      else toast("Escreva sua resposta primeiro.");
    };

    document.querySelectorAll("[data-close]").forEach((b) => {
      b.onclick = () => closeDialog($(b.dataset.close));
    });

    // Fecha dialogs ao clicar no backdrop
    document.querySelectorAll("dialog.modal").forEach((dlg) => {
      dlg.addEventListener("click", (e) => {
        if (e.target === dlg) closeDialog(dlg);
      });
    });
  }

  /* ---------- Stickers ---------- */
  function bindStickers() {
    document.querySelectorAll(".sticker-toggle").forEach((button) => {
      button.addEventListener("click", () => {
        const panel = $(button.dataset.stickerPanel);
        if (!panel) return;
        const willOpen = panel.hidden;

        document.querySelectorAll(".sticker-panel").forEach((item) => {
          item.hidden = true;
        });
        document.querySelectorAll(".sticker-toggle").forEach((b) => {
          b.setAttribute("aria-expanded", "false");
        });

        panel.hidden = !willOpen;
        button.setAttribute("aria-expanded", String(willOpen));
      });
    });

    document.querySelectorAll("[data-sticker]").forEach((button) => {
      button.addEventListener("click", () => {
        const panel = button.closest(".sticker-panel");
        if (!panel) return;

        const target =
          panel.id === "sendStickers" ? $("messageText") : $("replyText");
        if (!target) return;

        const sticker = button.dataset.sticker;
        const start = target.selectionStart ?? target.value.length;
        const end = target.selectionEnd ?? target.value.length;
        const before = target.value.slice(0, start);
        const after = target.value.slice(end);
        const spacer =
          before && !before.endsWith(" ") && !before.endsWith("\n") ? " " : "";

        target.value = before + spacer + sticker + after;
        target.focus();

        const cursor = (before + spacer + sticker).length;
        target.setSelectionRange(cursor, cursor);
        target.dispatchEvent(new Event("input", { bubbles: true }));

        panel.hidden = true;
        document.querySelectorAll(".sticker-toggle").forEach((b) => {
          b.setAttribute("aria-expanded", "false");
        });

        toast("Figurinha adicionada!");
      });
    });

    // Fecha painel de stickers com Esc ou clique fora
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      document.querySelectorAll(".sticker-panel").forEach((p) => {
        p.hidden = true;
      });
      document.querySelectorAll(".sticker-toggle").forEach((b) => {
        b.setAttribute("aria-expanded", "false");
      });
    });

    document.addEventListener("click", (e) => {
      if (
        e.target.closest(".sticker-panel") ||
        e.target.closest(".sticker-toggle")
      ) {
        return;
      }
      document.querySelectorAll(".sticker-panel").forEach((p) => {
        p.hidden = true;
      });
      document.querySelectorAll(".sticker-toggle").forEach((b) => {
        b.setAttribute("aria-expanded", "false");
      });
    });
  }

  /* ---------- Start ---------- */
  async function start() {
    bind();
    bindStickers();

    if (!configured) {
      $("authNote").textContent =
        "Primeiro configure config.js com a URL e a chave publishable do seu projeto Supabase.";
      showOwner(false);
      return;
    }

    if (!window.supabase) {
      toast("Não foi possível carregar o Supabase. Verifique a internet.");
      return;
    }

    client = window.supabase.createClient(
      cfg.SUPABASE_URL,
      cfg.SUPABASE_ANON_KEY
    );

    // Reage a login/logout em outras abas
    client.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        currentUser = null;
        profile = null;
        showOwner(false);
      }
    });

    const {
      data: { session },
    } = await client.auth.getSession();

    if (session) {
      currentUser = session.user;
      showOwner(true);
      try {
        await loadProfile();
      } catch (e) {
        toast(friendlyError(e));
      }
    } else {
      showOwner(false);
    }

    const hash = location.hash.slice(1);
    if (hash) {
      showSender(true);
      showOwner(false);
      $("sendPanel").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  // Executa quando o DOM estiver pronto
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();