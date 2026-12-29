# Navigation

This document describes how to move between tabs and places in stelaro, the keyboard shortcuts, and zoom.

## Tab keyboard operations

Tabs are operated with the following keys on each OS. On macOS they are in the app menu; on Linux and Windows they are window keys (Linux and Windows show no menu bar).

| Operation                         | macOS               | Linux and Windows                           |
| --------------------------------- | ------------------- | ------------------------------------------- |
| Open a new tab                    | Cmd+T               | Ctrl+Shift+T                                |
| Close the current tab             | Cmd+W               | Ctrl+Shift+W                                |
| Switch to the tab on the right    | Shift+Cmd+]         | Ctrl+Tab                                    |
| Switch to the tab on the left     | Shift+Cmd+[         | Ctrl+Shift+Tab                              |
| Move the current tab to the left  | Shift+Cmd+Page Up   | Ctrl+Shift+Page Up                          |
| Move the current tab to the right | Shift+Cmd+Page Down | Ctrl+Shift+Page Down                        |
| Close the window                  | Shift+Cmd+W         | The window's close button, Alt+F4 (Windows) |
| Quit the app                      | Cmd+Q               | Close the window                            |

- Switching wraps around to the opposite end. Moving does nothing at either end (it does not wrap around). On macOS, the keys for moving tabs are on Move Tab Left and Move Tab Right in the Window menu.
- Closing a connected tab also closes its connection. Closing the last tab opens a new one.
- You can reorder tabs by grabbing and dragging them sideways. While you hold a tab, the other tabs make room, and it moves to where you release it. Pressing Esc, or focus moving outside the window, cancels and returns it to its original position. With touch, the tab is not grabbed; the tab strip scrolls instead.
- Right-clicking a tab shows a menu with Move Tab Left, Move Tab Right, Open in Terminal, and Close Tab. The move items act after selecting that tab. The key for the same operation is shown at the right end of the move and close items.
- You can also close a tab with the × on the tab, a middle click, Delete on a focused tab (fn+delete on the built-in macOS keyboard), or Close Tab in the context menu. The Tab key does not stop on the close button (each tab is a single tab stop).
- The selected tab has the same background as the content below, and the line underneath is interrupted, so that it is drawn as one surface with the content. The left and right of its base connect to the line underneath with curves that flare outward. For 14px outward from where the curve becomes horizontal, a line in the tab border color continues and fades into the color of the line underneath, so that no seam shows. Tabs are spaced 28px apart so that this line does not overlap the neighboring tab. When there are too many tabs to fit, the spacing shrinks to 4px first, and then the tab width shrinks. When you select another tab, the border, curves, and fading line flow from the outline of the previous tab along the line underneath to the outline of the next tab, and the next tab is given an outline in the same gray as the line underneath before the line reaches it. A point of light sits at the head of the line, and the light weakens toward the tail (in light mode it is kept to a faint shadow). On arrival, the light spreads over the whole outline and fades out over about one second. It starts slowly, passes quickly, and arrives slowly. The backgrounds swap by changing their shade in place. If you select another tab while the motion is in progress, it changes direction from where it is. The bands below the tab bar (the confirmation band, the band for a failed read-only toggle, and the Reconnect band) appear as rounded frames inside that surface.
- The tab order is restored at the next startup. The position of the Global Settings tab is not restored.
- When the tabs do not fit in the tab bar, the tab strip scrolls horizontally (the vertical wheel also scrolls it). The edge on the side with more tabs fades, and the selected tab is scrolled into view.
- With the reduce motion setting (prefers-reduced-motion), there is no animation for opening, closing, reordering, or the line of the selected tab flowing.
- The Linux and Windows keys are used for tab operations even when focus is in a terminal or the YAML editor. The shell's Ctrl+T and Ctrl+W are not taken over.
- When closing a tab (by the × on the tab, a middle click, Delete, Close Tab in the context menu, Cmd+W, or Ctrl+Shift+W), if the tab has something to lose (unsaved edits, open terminals, file transfers in progress, a relay Job that is removed on close, and so on), a band below the tab bar asks first (the confirm button is "Close Tab"). While it is asking, the border of the tab in question turns red (because even when closing a tab that is not selected, the band appears inside the surface of the selected tab). If a save is in progress, it adds that the save will not stop when the tab is closed and will complete. If the tab's connection has port forwards, it adds that they will stop. If there is nothing left to lose while it is asking, the question is withdrawn.
- When closing the window or quitting the app (Cmd+Q, Shift+Cmd+W, the close button, Alt+F4), if any tab has something to lose, the app asks, listing what would be lost and the title of the tab (the confirm button is "Quit"). If there are port forwards, it adds that all of them will stop. If there is nothing to lose, it quits without asking.
- Quit from the Dock, logging out, and shutting down the OS cannot be intercepted to ask, and the app simply exits. macOS gives an app the chance to stop it with `applicationShouldTerminate:`, but Tauri's windowing layer (tao 0.38) does not receive it, and the app exits at `applicationWillTerminate:`. The state of tabs and windows is saved in a batch one second after a change, so only the changes made in the last second before exit may not be restored at the next startup.
- When the UI does not respond (is frozen), closing again after waiting at least 5 seconds quits without asking.

## Going back, and jumping by typing

With ‹ and › at the left end of the connection row, you can go back and forward through the places you viewed within a tab. A place is the combination of the list's kind and search conditions, a screen such as the map, and the resource and tab of the detail pane; up to 50 are remembered per cluster tab. Hovering over a button shows the name of the destination. They are discarded when the tab is closed and are not saved to the settings file.

| Operation                                     | macOS | Linux and Windows |
| --------------------------------------------- | ----- | ----------------- |
| Back                                          | Cmd+[ | Alt+←             |
| Forward                                       | Cmd+] | Alt+→             |
| Open the box for typing a destination (Go To) | Cmd+P | Ctrl+Shift+P      |

- The back and forward buttons of a mouse also work. On macOS, the keys are in the app's Go menu.
- Go To can also be opened from "Go To…" in the connection name menu.
- A `namespace/name` copied from the "⌄" menu in the detail pane can be typed as is.
- The back and forward keys are not used while focus is in the YAML editor or a terminal (the editor uses them for indentation, and the shell for moving by word). Go To opens from anywhere. The shell's Ctrl+K and Ctrl+P are not taken over.
- Search does not keep partially typed text. Only conditions whose results have caught up and that you have not changed for one second are kept. When you open a row right after typing, that condition is also kept. kubectl commands, and text that contains `--token` or `--password`, are not kept.
- Stepping through the previous and next resources one after another is combined into a single opened entry. If you go to a different place after going back, the forward side is discarded.
- If the resource you go back to no longer exists, the list behind it is shown, and you are told that it was not found.
- If there is something to lose (unsaved edits, open terminals, file transfers), you are asked first, as when closing the pane. While going back between tabs of the same resource, edits and terminals remain, so you are not asked.

Go To is a box where you type a kind, part of a name or namespace, and the tab you want to open, separated by spaces. Typing `po payments api logs` lists the pods whose name or namespace contains `payments` and `api`, and Enter opens straight to Logs. The search box narrows the current list, while Go To moves to another place.

- Resources are not read until you finish typing the kind (by typing a space after it). The kind can also be written as a short name, as with `kind=` in search. Once you finish typing it, the list of that kind is read just once. While it is being read, the box says so, and if it cannot be read, it shows the reason and "Retry".
- A tab name is read only from the last word. A name of a tab that the kind does not have is read as part of the resource name.
- The candidates also include the list of that kind, screens such as Cluster Map, and tabs of other open clusters. A pasted reference or `kubectl` command shows where it opens, read the same way as in the search box. Operations that change the cluster are not offered.
- When listing all namespaces is rejected, only the namespaces whose rows could be read before are read, and their names are shown. When the list is cut off at the limit of 5,000 items, it says so.

## Keyboard shortcut list (Keyboard Shortcuts)

The keyboard button at the right end of the tab bar, or F1, shows the list of keys defined by the app, grouped by where they are received. They are written in the style of the OS (⌘P on macOS, Ctrl+Shift+P elsewhere), and operations that are not assigned on that OS are not shown. A key that is not received in some places has those places noted. On macOS, it can also be opened from "Keyboard Shortcuts" in the Help menu.

- Standard component keys, such as moving through menus and rows with the arrows, are not listed.
- F1 is not received while focus is in a terminal or the YAML editor (terminal applications and the editor's command list use it).
- The keys in the list, menus, and tooltips are all generated from the table in `src/domain/keys.ts`. To add a key, add it to the table and add its name to `src/adapter/in/components/key-names.ts` (if you forget, type checking fails). `src/adapter/in/tests/keys.test.ts` verifies that the table matches the actual bindings.

## Zoom

The whole UI can be shown at a zoom of 80%, 90%, 100%, 110%, 125%, or 150%. Change it with "Zoom" under Appearance in Global Settings, or with the following keys. The new value is briefly shown at the top of the screen, saved to the settings file, and used at the next startup.

| Operation     | macOS | Linux and Windows |
| ------------- | ----- | ----------------- |
| Zoom in       | Cmd+= | Ctrl+=            |
| Zoom out      | Cmd+- | Ctrl+-            |
| Reset to 100% | Cmd+0 | Ctrl+0            |

- While the cluster map is shown, the same keys act on the map's zoom. Change the zoom of the whole UI in Global Settings or in the View menu on macOS (Zoom In, Zoom Out, Actual Size).
- They work even when focus is in a terminal. The Ctrl+_ used by the shell is not taken over.
- The upper limit of 150% is a value at which the connection name, the Read-only button, and the list operations are still within reach even in a window of the minimum width. If the settings file contains a value outside the range, the UI is shown at 80% or 150%.
- When you zoom beyond 125% and narrow the window, the rows of controls above the list and map wrap.
