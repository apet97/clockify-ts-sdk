// Every page and recording remains usable without JavaScript.
(() => {
    const form = document.querySelector("form[data-unit]");
    if (!form) return;
    const controls = [...form.querySelectorAll("input, select")];
    const output = document.querySelector("output");
    const empty = document.querySelector(".empty");
    const items = [...document.querySelectorAll("[data-item]")].map(node => ({
        node,
        text: (node.textContent + " " + (node.dataset.query || "")).toLowerCase(),
    }));
    const url = new URL(location.href);
    for (const control of controls) {
        control.value = url.searchParams.get(control.name) || "";
        if (!control.value) control.value = "";
    }
    function filter() {
        let shown = 0;
        const terms = form.querySelector("input").value.trim().toLowerCase().split(/\s+/);
        const active = [];
        for (const { name, value } of controls) {
            if (value) {
                url.searchParams.set(name, value);
                if (name !== "q") active.push([name, value]);
            } else url.searchParams.delete(name);
        }
        for (const {node, text} of items) {
            node.hidden = !terms.every(term => text.includes(term)) ||
                !active.every(([name, value]) => (node.dataset[name] || "").split(" ").includes(value));
            if (!node.hidden) shown++;
        }
        output.textContent = `${shown} of ${items.length} ${form.dataset.unit}${items.length === 1 ? "" : "s"}`;
        empty.hidden = shown !== 0;
        if (location.protocol !== "file:" && url.href !== location.href) history.replaceState(null, "", url.href);
    }
    form.addEventListener("input", filter);
    form.addEventListener("reset", e => {
        e.preventDefault();
        for (const control of controls) control.value = "";
        filter();
    });
    form.addEventListener("submit", e => {
        e.preventDefault();
        filter();
        if (items.filter(item => !item.node.hidden).length === 1) {
            const item = items.find(item => !item.node.hidden).node;
            if (item.matches("a.line")) item.click();
        }
    });
    form.hidden = false;
    filter();
})();
