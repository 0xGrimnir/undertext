// SPDX-License-Identifier: Apache-2.0
const lift = document.getElementById("lift"), sheet = document.getElementById("sheet");
const set = () => { sheet.style.setProperty("--cut", `${lift.value}%`); lift.setAttribute("aria-valuetext", `${lift.value} percent as printed`); };
// A press anywhere on the page moves the line there, on every browser.
lift.addEventListener("pointerdown", (e) => { const b = sheet.getBoundingClientRect(); lift.value = ((e.clientX - b.left) / b.width) * 100; set(); });
lift.addEventListener("pointermove", (e) => { if (!e.buttons) return; const b = sheet.getBoundingClientRect(); lift.value = ((e.clientX - b.left) / b.width) * 100; set(); });
lift.addEventListener("input", set);
set();
