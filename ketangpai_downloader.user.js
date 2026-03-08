// ==UserScript==
// @name         课堂派课件下载助手 (PPT/PDF)
// @namespace    http://tampermonkey.net/
// @version      4.0.0
// @description  课堂派不可下载课件的PDF生成工具。逐页滚动截取预览画面，合并生成完整高质量PDF。
// @author       ypicx
// @match        *://*.ketangpai.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_download
// @require      https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js
// @icon         https://www.ketangpai.com/favicon.ico
// @run-at       document-idle
// @connect      *
// ==/UserScript==

(function() {
    'use strict';

    // ============================================
    // v4.0 核心修复：
    // 课堂派使用虚拟滚动，scrollHeight 会动态变化。
    // 旧版按比例滚动会导致后半部分页面被跳过。
    //
    // 新方案：
    //   1. 先探测单页高度（通过找到页面元素或滚动差值）
    //   2. 每次滚动一个固定的"页面高度"距离
    //   3. 每次滚动后收集当前视口内所有新出现的大图
    //   4. 智能等待：直到新图片出现或超时才继续
    // ============================================

    let buttonAdded = false;
    const IS_DOCUMENT_FRAME = (window.location.hostname === 'document.ketangpai.com');

    if (IS_DOCUMENT_FRAME) {
        waitForContent(() => injectButton());
    }

    function waitForContent(callback) {
        let attempts = 0;
        const timer = setInterval(() => {
            attempts++;
            if (document.body && (document.querySelectorAll('img, canvas').length > 0 || attempts > 20)) {
                clearInterval(timer);
                callback();
            }
        }, 1000);
    }

    function injectButton() {
        if (buttonAdded) return;
        buttonAdded = true;

        const btn = document.createElement('button');
        btn.innerText = '📥 生成PDF下载';
        btn.id = 'ketangpai-pdf-btn';
        Object.assign(btn.style, {
            position: 'fixed',
            bottom: '20px',
            right: '20px',
            zIndex: '2147483647',
            padding: '10px 20px',
            backgroundColor: '#4CAF50',
            color: 'white',
            border: 'none',
            borderRadius: '8px',
            cursor: 'pointer',
            boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
            fontSize: '14px',
            fontWeight: 'bold',
            fontFamily: 'Microsoft YaHei, sans-serif',
        });

        btn.addEventListener('click', async () => {
            if (btn.disabled) return;
            btn.disabled = true;
            btn.style.backgroundColor = '#888';
            btn.style.cursor = 'wait';
            try {
                await startCapture(btn);
                btn.innerText = '✅ 下载完成！';
                btn.style.backgroundColor = '#2196F3';
                setTimeout(() => resetBtn(btn), 4000);
            } catch (err) {
                console.error('[课堂派下载助手] 错误:', err);
                btn.innerText = '❌ 失败,点击重试';
                btn.style.backgroundColor = '#f44336';
                btn.disabled = false;
                btn.style.cursor = 'pointer';
            }
        });

        document.body.appendChild(btn);
        console.log('[课堂派下载助手] 按钮已注入');
    }

    function resetBtn(b) {
        b.innerText = '📥 生成PDF下载';
        b.disabled = false;
        b.style.backgroundColor = '#4CAF50';
        b.style.cursor = 'pointer';
    }

    // ==========================================
    // 核心：逐页滚动 + 实时截取（v4修复版）
    // ==========================================
    async function startCapture(btn) {
        // 1. 检测总页数
        const totalPages = detectTotalPages();
        console.log(`[课堂派下载助手] 检测到总页数: ${totalPages}`);
        btn.innerText = `⏳ 共 ${totalPages} 页，准备截取...`;

        // 2. 找到滚动容器
        const scrollEl = findScrollContainer();
        if (!scrollEl) throw new Error('找不到滚动容器，无法自动翻页');

        // 3. 先滚到最顶部，等待稳定
        scrollEl.scrollTop = 0;
        await sleep(800);

        // 4. 探测单页高度
        const pageHeight = detectPageHeight(scrollEl);
        console.log(`[课堂派下载助手] 探测到单页高度: ${pageHeight}px`);

        // 5. 逐页滚动截取——用全局 Set 收集所有已见过的 img URL
        const collectedImages = []; // base64 数组
        const seenUrls = new Set();

        // 先截取第一页（当前视口）
        btn.innerText = `⏳ 截取第 1/${totalPages} 页...`;
        await sleep(300);
        const firstPageImgs = await captureAllNewInView(seenUrls);
        for (const img of firstPageImgs) {
            collectedImages.push(img);
        }
        console.log(`[课堂派下载助手] 第1页截取了 ${firstPageImgs.length} 张图`);

        // 从第2页开始逐页滚动
        for (let page = 2; page <= totalPages; page++) {
            btn.innerText = `⏳ 截取第 ${page}/${totalPages} 页...`;

            // 滚动一个页面高度
            const targetScroll = (page - 1) * pageHeight;
            scrollEl.scrollTop = targetScroll;

            // 智能等待：等待新的大图出现
            const newImgs = await waitForNewImages(seenUrls, 3000);

            if (newImgs.length > 0) {
                for (const img of newImgs) {
                    collectedImages.push(img);
                }
                console.log(`[课堂派下载助手] 第${page}页截取了 ${newImgs.length} 张图 (累计 ${collectedImages.length})`);
            } else {
                // 没有新图出现，尝试canvas截取
                const canvasImg = captureCanvas();
                if (canvasImg) {
                    collectedImages.push(canvasImg);
                    console.log(`[课堂派下载助手] 第${page}页通过canvas截取 (累计 ${collectedImages.length})`);
                } else {
                    console.warn(`[课堂派下载助手] 第${page}页未能截取到内容`);
                }
            }
        }

        // 如果收集的数量远少于总页数，用更细粒度的滚动再扫一遍
        if (collectedImages.length < totalPages * 0.8) {
            console.log(`[课堂派下载助手] 收集不足(${collectedImages.length}/${totalPages})，开始补充扫描...`);
            btn.innerText = `⏳ 补充扫描中...`;
            await supplementaryScan(scrollEl, pageHeight, totalPages, seenUrls, collectedImages, btn);
        }

        console.log(`[课堂派下载助手] 总共截取 ${collectedImages.length} 页`);

        if (collectedImages.length === 0) {
            throw new Error('未能截取到任何页面内容。请刷新页面后重试。');
        }

        // 6. 生成PDF
        btn.innerText = `⏳ 合成PDF (${collectedImages.length}页)...`;
        await buildPDF(collectedImages, btn);
    }

    // ========== 补充扫描：逐像素小步滚动，捡漏遗漏的页面 ==========
    async function supplementaryScan(scrollEl, pageHeight, totalPages, seenUrls, collectedImages, btn) {
        // 回到顶部
        scrollEl.scrollTop = 0;
        await sleep(500);

        // 用半页高度为步长滚动
        const step = Math.max(Math.floor(pageHeight * 0.5), 100);
        const maxScroll = scrollEl.scrollHeight;
        let pos = 0;

        while (pos < maxScroll && collectedImages.length < totalPages) {
            scrollEl.scrollTop = pos;
            await sleep(400);

            const newImgs = await captureAllNewInView(seenUrls);
            for (const img of newImgs) {
                collectedImages.push(img);
            }

            if (newImgs.length > 0) {
                btn.innerText = `⏳ 补充扫描 (${collectedImages.length}/${totalPages})...`;
            }

            pos += step;
            // 在滚动过程中 scrollHeight 可能增大，更新上限
            if (scrollEl.scrollHeight > maxScroll) {
                // maxScroll 不限制，但防止无限循环
            }
        }
    }

    // ========== 检测总页数 ==========
    function detectTotalPages() {
        // 通常页面上有 "1 / 40" 这样的文本
        const allText = document.body.innerText;
        // 匹配 "X / Y" 或 "X/Y" 模式
        const match = allText.match(/(\d+)\s*[\/]\s*(\d+)/);
        if (match) return parseInt(match[2]);

        // 尝试从 .page 元素数量推断
        const pages = document.querySelectorAll('.page, [data-page-number]');
        if (pages.length > 0) return pages.length;

        // 默认
        return 40;
    }

    // ========== 探测单页高度 ==========
    function detectPageHeight(scrollEl) {
        // 方法1：查找页面元素，取其高度+间距
        const pageElements = document.querySelectorAll('.page, [data-page-number], [class*="page"]');
        if (pageElements.length >= 2) {
            const first = pageElements[0].getBoundingClientRect();
            const second = pageElements[1].getBoundingClientRect();
            const diff = Math.abs(second.top - first.top);
            if (diff > 100) return diff;
        }
        if (pageElements.length >= 1) {
            const rect = pageElements[0].getBoundingClientRect();
            if (rect.height > 100) return rect.height + 10; // 加一点间距
        }

        // 方法2：查找大图（课件页），取其高度
        const imgs = Array.from(document.querySelectorAll('img')).filter(
            img => (img.naturalHeight || img.clientHeight) > 200 && (img.naturalWidth || img.clientWidth) > 200
        );
        if (imgs.length > 0) {
            const h = imgs[0].clientHeight || imgs[0].naturalHeight;
            if (h > 100) return h + 10;
        }

        // 方法3：用视口高度作为近似值
        return scrollEl.clientHeight;
    }

    // ========== 找滚动容器 ==========
    function findScrollContainer() {
        // PDF.js 常见容器
        const candidates = [
            document.querySelector('#viewerContainer'),
            document.querySelector('.pdfViewer'),
            document.querySelector('#viewer'),
            document.querySelector('[class*="viewer"]'),
            document.querySelector('[class*="scroll"]'),
            document.querySelector('[style*="overflow"]'),
        ];

        for (const el of candidates) {
            if (el && el.scrollHeight > el.clientHeight) return el;
        }

        // 兜底：查找具有 overflow 且 scrollHeight > clientHeight 的元素
        const all = document.querySelectorAll('div');
        for (const el of all) {
            const style = window.getComputedStyle(el);
            if ((style.overflow === 'auto' || style.overflow === 'scroll' ||
                 style.overflowY === 'auto' || style.overflowY === 'scroll') &&
                el.scrollHeight > el.clientHeight + 100) {
                return el;
            }
        }

        return document.documentElement;
    }

    // ========== 智能等待新图片出现 ==========
    async function waitForNewImages(seenUrls, timeoutMs) {
        const deadline = Date.now() + timeoutMs;
        let results = [];

        while (Date.now() < deadline) {
            results = await captureAllNewInView(seenUrls);
            if (results.length > 0) return results;
            await sleep(200);
        }

        return results;
    }

    // ========== 截取当前视口内所有新的大图 ==========
    async function captureAllNewInView(seenUrls) {
        const results = [];
        const imgs = Array.from(document.querySelectorAll('img'));

        for (const img of imgs) {
            if (!img.src || !img.src.startsWith('http')) continue;
            if (seenUrls.has(img.src)) continue;

            const lower = img.src.toLowerCase();
            if (lower.includes('avatar') || lower.includes('icon') || lower.includes('logo') || lower.endsWith('.svg')) continue;

            // 检查是否是大图（课件页图片通常比较大）
            const w = img.naturalWidth || img.clientWidth;
            const h = img.naturalHeight || img.clientHeight;
            if (w > 200 && h > 200) {
                seenUrls.add(img.src);
                try {
                    const base64 = await fetchImageBase64(img.src);
                    if (base64 && base64.length > 1000) {
                        results.push(base64);
                    }
                } catch (e) {
                    console.warn('图片下载失败:', img.src, e);
                }
            }
        }

        return results;
    }

    // ========== 截取当前可见的canvas（备选） ==========
    function captureCanvas() {
        const canvases = Array.from(document.querySelectorAll('canvas')).filter(c => c.width > 200 && c.height > 200);
        for (const canvas of canvases) {
            try {
                const ctx = canvas.getContext('2d');
                if (!ctx) continue;
                const sample = ctx.getImageData(
                    Math.floor(canvas.width * 0.3),
                    Math.floor(canvas.height * 0.3),
                    10, 10
                );
                let hasContent = false;
                for (let i = 3; i < sample.data.length; i += 4) {
                    if (sample.data[i] > 0) { hasContent = true; break; }
                }
                if (!hasContent) continue;

                const tmpC = document.createElement('canvas');
                tmpC.width = canvas.width;
                tmpC.height = canvas.height;
                const tmpCtx = tmpC.getContext('2d');
                tmpCtx.fillStyle = '#FFFFFF';
                tmpCtx.fillRect(0, 0, tmpC.width, tmpC.height);
                tmpCtx.drawImage(canvas, 0, 0);
                const base64 = tmpC.toDataURL('image/png');
                if (base64 && base64.length > 2000) return base64;
            } catch (e) {
                // canvas可能被跨域污染，跳过
            }
        }
        return null;
    }

    // ========== 跨域图片下载 ==========
    function fetchImageBase64(url) {
        if (url.startsWith('data:image')) return Promise.resolve(url);
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: "GET",
                url: url,
                responseType: "blob",
                headers: {
                    "Referer": window.location.href,
                    "Origin": window.location.origin,
                },
                onload: (resp) => {
                    if (resp.status === 200 && resp.response) {
                        const reader = new FileReader();
                        reader.onloadend = () => resolve(reader.result);
                        reader.onerror = () => reject(new Error('FileReader失败'));
                        reader.readAsDataURL(resp.response);
                    } else {
                        reject(new Error('HTTP ' + resp.status));
                    }
                },
                onerror: reject
            });
        });
    }

    // ========== 构建PDF ==========
    async function buildPDF(imageDataList, btn) {
        const { jsPDF } = window.jspdf;

        const firstImg = await loadImg(imageDataList[0]);
        if (!firstImg) throw new Error('无法解析首页图片');

        const orient = firstImg.width > firstImg.height ? 'landscape' : 'portrait';
        const pdf = new jsPDF({
            orientation: orient,
            unit: 'px',
            format: [firstImg.width, firstImg.height],
            hotfixes: ["px_scaling"]
        });

        for (let i = 0; i < imageDataList.length; i++) {
            btn.innerText = `⏳ 写入 ${i + 1}/${imageDataList.length} 页...`;
            const img = await loadImg(imageDataList[i]);
            if (!img) continue;

            if (i > 0) {
                pdf.addPage([img.width, img.height], img.width > img.height ? 'l' : 'p');
            }

            const fmt = imageDataList[i].includes('image/png') ? 'PNG' : 'JPEG';
            pdf.addImage(img, fmt, 0, 0, img.width, img.height, undefined, 'FAST');
        }

        let title = '课堂派课件';
        try { title = document.title || title; } catch(e) {}
        title = title.replace(/[\/\\:\*\?"<>\|]/g, '_').substring(0, 80);

        btn.innerText = '⏳ 触发下载...';
        const blob = pdf.output('blob');
        const blobUrl = URL.createObjectURL(blob);

        if (typeof GM_download === 'function') {
            await new Promise((resolve) => {
                GM_download({
                    url: blobUrl,
                    name: `${title}.pdf`,
                    saveAs: true,
                    onload: () => { URL.revokeObjectURL(blobUrl); resolve(); },
                    onerror: () => { fallbackDL(blobUrl, `${title}.pdf`); resolve(); }
                });
            });
        } else {
            fallbackDL(blobUrl, `${title}.pdf`);
        }
    }

    function loadImg(src) {
        return new Promise(resolve => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = () => resolve(null);
            i.src = src;
        });
    }

    function fallbackDL(url, name) {
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 2000);
    }

    function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

})();
