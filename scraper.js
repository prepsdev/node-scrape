const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

async function readCSV(filePath) {
  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split('\n').filter(line => line.trim());
  return lines.slice(1).map(line => line.trim());
}

async function login(page, username, password) {
  console.log('Navigating to login page...');
  await page.goto('https://portal.pacificbestinc.com/user/login', { waitUntil: 'networkidle2' });
  
  console.log('Waiting for login form...');
  await page.waitForSelector('label.fieldGroup_from_PortalSearchBarField-css_3wL.field_from_Login-css_3Gf input[type="text"]', { timeout: 10000 });
  
  console.log('Entering credentials...');
  const usernameInput = await page.$('label.fieldGroup_from_PortalSearchBarField-css_3wL.field_from_Login-css_3Gf input[type="text"]');
  await usernameInput.type(username);
  
  const passwordInput = await page.$('label.fieldGroup_from_PortalSearchBarField-css_3wL.field_from_Login-css_3Gf input[type="password"]');
  await passwordInput.type(password);
  
  console.log('Submitting login form...');
  await page.keyboard.press('Enter');
  
  console.log('Waiting for login to complete...');
  await page.waitForFunction(
    () => {
      const loginFields = document.querySelectorAll('label.field_from_Login-css_3Gf');
      return loginFields.length === 0;
    },
    { timeout: 30000 }
  );
  
  await new Promise(resolve => setTimeout(resolve, 2000));
  
  console.log('Login successful!');
}

async function searchPartWithInterception(page, partNumber) {
  console.log(`\nSearching for part: ${partNumber}`);
  
  let apiResponse = null;
  let responseReceived = false;
  
  const responseHandler = async (response) => {
    const url = response.url();
    const encodedPartNumber = encodeURIComponent(partNumber);
    if (url.includes('portalapi.pacificbestinc.com/item-search') && url.includes(`partNumber=${encodedPartNumber}`)) {
      const status = response.status();
      console.log(`API request detected - Status: ${status}`);
      
      if (status === 200) {
        try {
          const text = await response.text();
          apiResponse = JSON.parse(text);
          responseReceived = true;
          console.log(`API response captured for ${partNumber} - ${apiResponse.data ? apiResponse.data.length : 0} results`);
        } catch (error) {
          console.log(`Error parsing API response: ${error.message}`);
          responseReceived = true;
        }
      }
    }
  };
  
  page.on('response', responseHandler);
  
  try {
    await page.waitForSelector('label.fieldGroup_from_PortalSearchBarField-css_3wL.noFill input[type="text"]', { timeout: 10000 });
    
    const searchInput = await page.$('label.fieldGroup_from_PortalSearchBarField-css_3wL.noFill input[type="text"]');
    await searchInput.click({ clickCount: 3 });
    await new Promise(resolve => setTimeout(resolve, 300));
    await searchInput.type(partNumber, { delay: 50 });
    
    await page.keyboard.press('Enter');
    
    const maxWait = 10000;
    const startTime = Date.now();
    while (!responseReceived && (Date.now() - startTime) < maxWait) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    
    page.off('response', responseHandler);
    
    if (!apiResponse || !apiResponse.data || apiResponse.data.length === 0) {
      console.log(`No results found for ${partNumber}`);
      return null;
    }
    
    console.log(`Found ${apiResponse.data.length} result(s)`);
    
    const results = apiResponse.data.map(item => ({
      partsLink: item.Partslink || 'N/A',
      certCategory: item.certCategory || 'N/A',
      yourPrice: item.price || 'N/A',
      listPrice: item.listPrice || 'N/A',
      oem: item.oem || 'N/A'
    }));
    
    results.forEach(result => {
      console.log(`\n--- Part Details ---`);
      console.log(`OEM: ${result.oem}`);
      console.log(`PARTSLINK: ${result.partsLink}`);
      console.log(`CERT Category: ${result.certCategory}`);
      console.log(`Your Price: $${result.yourPrice}`);
      console.log(`List Price: $${result.listPrice}`);
    });
    
    return results;
  } catch (error) {
    page.off('response', responseHandler);
    console.log(`Error during search: ${error.message}`);
    return null;
  }
}

async function main() {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf-8'));
  const partNumbers = await readCSV(path.join(__dirname, 'parts.csv'));
  
  console.log('Starting Puppeteer...');
  const browser = await puppeteer.launch({
    headless: false,
    defaultViewport: null,
    args: ['--start-maximized']
  });
  
  const page = await browser.newPage();
  
  try {
    await login(page, config.username, config.password);
    
    const allResults = [];
    
    for (const batchQuery of partNumbers) {
      const searchedParts = batchQuery.split(/\s+/);
      const results = await searchPartWithInterception(page, batchQuery);
      
      if (!results || results.length === 0) {
        searchedParts.forEach(partCode => {
          allResults.push({
            searchedPart: partCode,
            oem: '-',
            partsLink: partCode,
            certCategory: '-',
            yourPrice: '-',
            listPrice: '-',
            status: 'PAC No list',
            rowColor: 'red'
          });
        });
      } else {
        const resultsByPartLink = {};
        results.forEach(result => {
          if (!resultsByPartLink[result.partsLink]) {
            resultsByPartLink[result.partsLink] = [];
          }
          resultsByPartLink[result.partsLink].push(result);
        });
        
        searchedParts.forEach(partCode => {
          const partResults = resultsByPartLink[partCode];
          
          if (!partResults || partResults.length === 0) {
            allResults.push({
              searchedPart: partCode,
              oem: '-',
              partsLink: partCode,
              certCategory: '-',
              yourPrice: '-',
              listPrice: '-',
              status: 'PAC No list',
              rowColor: 'red'
            });
          } else {
            const capaResult = partResults.find(r => r.certCategory === 'CAPA');
            const capaResultzero = capaResult || partResults[0];

            if (capaResult) {
              const isZero = capaResult.listPrice > 0;
              allResults.push({
                searchedPart: partCode,
                oem: capaResult.oem,
                partsLink: capaResult.partsLink,
                certCategory: capaResult.certCategory,
                yourPrice: capaResult.yourPrice,
                listPrice: capaResult.listPrice,
                status: isZero ? '' : 'CAPA No Price',
                rowColor: isZero ? '' : 'yellow'
              });
            } else {
              allResults.push({
                searchedPart: partCode,
                oem: capaResultzero.oem,
                partsLink: partCode,
                certCategory: '-',
                yourPrice: '-',
                listPrice: '-',
                status: 'CAPA Not Found',
                rowColor: ''
              });
            }
          }
        });
      }
      
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    
    const workbook = XLSX.utils.book_new();
    const worksheetData = [
      ['OEM', 'Partlink', 'Cert Category', 'Your Price', 'List Price', 'Status']
    ];
    
    allResults.forEach(result => {
      worksheetData.push([
        result.oem,
        result.partsLink,
        result.certCategory,
        result.yourPrice,
        result.listPrice,
        result.status
      ]);
    });
    
    const worksheet = XLSX.utils.aoa_to_sheet(worksheetData);
    
    worksheet['!cols'] = [
      { wch: 15 },
      { wch: 15 },
      { wch: 15 },
      { wch: 12 },
      { wch: 12 },
      { wch: 20 }
    ];
    
    allResults.forEach((result, index) => {
      const rowNum = index + 2;
      ['A', 'B', 'C', 'D', 'E'].forEach(col => {
        const cellRef = `${col}${rowNum}`;
        if (!worksheet[cellRef]) worksheet[cellRef] = { t: 's', v: '' };
        
        if (!worksheet[cellRef].s) worksheet[cellRef].s = {};
        
        if (result.rowColor === 'red') {
          worksheet[cellRef].s.fill = {
            fgColor: { rgb: "FFFF0000" }
          };
          worksheet[cellRef].s.font = { color: { rgb: "FFFFFFFF" } };
        } else if (result.rowColor === 'yellow') {
          worksheet[cellRef].s.fill = {
            fgColor: { rgb: "FFFFFF00" }
          };
        }
      });
    });
    
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Results');
    
    const excelFile = path.join(__dirname, 'results.xlsx');
    XLSX.writeFile(workbook, excelFile);
    console.log(`\n\nResults saved to ${excelFile}`);
    
  } catch (error) {
    console.error('Error occurred:', error);
  } finally {
    console.log('\nPress Ctrl+C to close the browser or wait 10 seconds...');
    await new Promise(resolve => setTimeout(resolve, 10000));
    await browser.close();
  }
}

main();
