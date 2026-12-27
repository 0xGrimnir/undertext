// SPDX-License-Identifier: Apache-2.0
// The toolbar button opens Undertext in a tab. This is all the extension adds
// to the application, and it needs no permission.
const browserApi = globalThis.browser ?? globalThis.chrome;
browserApi.action.onClicked.addListener(() => browserApi.tabs.create({ url: browserApi.runtime.getURL("undertext.html") }));
