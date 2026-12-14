import { When, Then } from '@badeball/cypress-cucumber-preprocessor';

const filename = 'depot-valide.xml';
const failedFilename = 'depot-controle-en-echec.xml';
const masaReport = 'Retour MASA pour le dépôt';
let depotId: string;

function checkConfirmationButton() {
  cy.contains('button', 'Confirmer le dépôt')
    .should('be.enabled')
    .should(($button) => {
      const button = $button[0];
      expect(button.offsetWidth).to.be.lessThan(button.parentElement!.clientWidth);
      expect(button.scrollWidth).to.be.at.most(button.clientWidth);
    });
}

When('je sélectionne un fichier XML valide', () => {
  cy.visit('/depot/upload');
  cy.contains('p', 'Vous pourrez vérifier les informations du fichier').should(($hint) => {
    const icon = getComputedStyle($hint[0], '::before');
    expect(icon.maskImage).not.to.eq('none');
    expect(parseFloat(icon.width)).to.be.greaterThan(0);
  });
  cy.get('input[type="file"]').then(($input) => {
    const input = $input[0];
    const top = $input.offset()?.top;
    const height = input.offsetHeight;
    cy.wrap($input).selectFile(`fixtures/files/${filename}`, { scrollBehavior: false });
    cy.contains('button', 'Confirmer le dépôt').should('be.enabled');
    cy.get('input[type="file"]').should(($current) => {
      expect($current[0]).to.equal(input);
      expect($current.offset()?.top).to.equal(top);
      expect(input.offsetHeight).to.equal(height);
    });
  });
});

Then('le fichier apparaît dans la zone de dépôt avec son récapitulatif en dessous', () => {
  cy.location('pathname').should('eq', '/depot/upload');
  cy.get('input[type="file"]').closest('label').should('contain.text', filename).and('contain.text', '1,5 Ko');
  cy.contains('h2', 'Informations du fichier')
    .closest('.fr-card')
    .within(() => {
      cy.contains('01/01/2024 – 31/12/2024').should('be.visible');
      cy.contains('Droits de dépôt vérifiés').should('be.visible');
    });
  checkConfirmationButton();
  cy.viewport(375, 812);
  checkConfirmationButton();
  cy.viewport(Cypress.config('viewportWidth'), Cypress.config('viewportHeight'));
});

function confirmUpload() {
  cy.intercept('POST', '**/api/depot/*/upload/complete').as('upload');
  cy.contains('button', 'Confirmer le dépôt').click();
  cy.wait('@upload').then(({ response }) => {
    expect(response?.statusCode).to.eq(201);
    depotId = (response?.body as { id: string }).id;
  });
  cy.location('pathname').should('eq', '/depot/upload');
  cy.contains('Votre dépôt a bien été enregistré').should('be.visible');
  cy.contains('a', 'Consulter le dépôt').should(($link) => expect($link.attr('href')).to.eq(`/controle/${depotId}`));
}

When('je confirme le dépôt', confirmUpload);

Then('je peux consulter le dépôt ou déposer un autre fichier', () => {
  cy.contains('a', 'Consulter le dépôt').should('be.visible');
  cy.contains('button', 'Déposer un autre fichier')
    .should('be.visible')
    .should(($button) => {
      const button = $button[0];
      const group = button.parentElement!;
      const left = group.querySelector('a')!.getBoundingClientRect().left;
      const right = button.getBoundingClientRect().right;
      const bounds = group.getBoundingClientRect();
      expect(left - bounds.left).to.be.closeTo(bounds.right - right, 1);
    });
});

When('je choisis de déposer un autre fichier', () => {
  cy.contains('button', 'Déposer un autre fichier').click();
});

Then('le formulaire de dépôt est prêt pour un nouveau fichier', () => {
  cy.location('pathname').should('eq', '/depot/upload');
  cy.get('input[type="file"]').should('be.enabled').and('have.value', '');
  cy.contains(filename).should('not.exist');
  cy.contains('Informations du fichier').should('not.exist');
  cy.contains('button', 'Confirmer le dépôt').should('not.exist');
});

function uploadFile(file: string) {
  cy.visit('/depot/upload');
  cy.get('input[type="file"]').selectFile(`fixtures/files/${file}`);
  cy.contains('button', 'Confirmer le dépôt').should('be.enabled');
  confirmUpload();
  cy.visit('/dashboard');
}

When("je dépose un fichier d'autosurveillance valide", () => {
  uploadFile(filename);
});

When("je dépose un fichier d'autosurveillance avec un type d'ouvrage inconnu", () => {
  uploadFile(failedFilename);
});

Then('le dépôt apparaît dans mon tableau de bord', () => {
  cy.contains('tr', filename, { timeout: 20000 }).should('be.visible');
});

function waitForWorkerJob(
  queue: 'process_file' | 'controle_metier' | 'controle_sandre_upload' | 'controle_sandre_poll' | 'send_to_sftp' | 'process_after_masa_webhook',
) {
  const deadline = Date.now() + 90000;
  const poll = (): void => {
    cy.task<string | null>('workerJobState', { depotId, queue }).then((state) => {
      if (state === 'completed') {
        return;
      }
      expect(state, `${queue} job has not failed`).to.not.eq('failed');
      expect(Date.now(), `${queue} completion deadline`).to.be.lessThan(deadline);
      cy.wait(500).then(poll);
    });
  };
  poll();
}

Then('son traitement par le worker est terminé', () => {
  // The depot stays in progress until MASA calls the webhook.
  waitForWorkerJob('process_file');
  waitForWorkerJob('controle_metier');
});

Then("le dépôt est envoyé au SFTP de l'Agent Verseau", () => {
  // En production, le webhook MASA ne peut survenir qu'après l'envoi du fichier
  // au SFTP de l'Agent Verseau, lui-même conditionné par la fin du contrôle
  // SANDRE : attendre la fin de l'envoi SFTP avant de simuler le retour MASA.
  waitForWorkerJob('controle_sandre_upload');
  waitForWorkerJob('controle_sandre_poll');
  waitForWorkerJob('send_to_sftp');
});

function sendMasaReturn(statut: 'Intégré' | 'Rejeté') {
  return cy.env<{ MASA_API_KEY: string }>(['MASA_API_KEY']).then(({ MASA_API_KEY: apiKey }) =>
    cy.request({
      method: 'POST',
      url: 'http://localhost:3000/api/webhook/masa/agent-verseau',
      headers: { 'x-api-key': apiKey },
      log: false,
      body: {
        verseau2DepotId: depotId,
        numeroDepotVerseau1: `V1-${depotId}`,
        statut,
        rapport: `${masaReport} : ${statut}`,
      },
    })
      .its('status')
      .should('eq', 200),
  );
}

When("MASA confirme l'intégration du dépôt", () => sendMasaReturn('Intégré'));
When('MASA rejette le dépôt', () => sendMasaReturn('Rejeté'));

Then('le retour MASA est traité par le worker', () => {
  waitForWorkerJob('process_after_masa_webhook');
});

function checkMasaStatusOnDashboard(status: 'Intégré' | 'Rejeté') {
  cy.visit('/dashboard');
  cy.contains('tr', `V1-${depotId}`, { timeout: 20000 }).within(() => {
    cy.contains(filename).should('be.visible');
    cy.contains(status).should('be.visible');
    cy.contains('a', 'Voir').click();
  });
  cy.location('pathname').should('eq', `/controle/${depotId}`);
}

Then('le dépôt est affiché comme intégré dans mon tableau de bord', () => checkMasaStatusOnDashboard('Intégré'));
Then('le dépôt est affiché comme rejeté dans mon tableau de bord', () => checkMasaStatusOnDashboard('Rejeté'));

Then("le résultat d'intégration MASA est consultable", () => {
  // Successful MASA results are hidden by the default control filters.
  cy.get('[data-testid="clickable-stat-card-Succès"] button').click();
  cy.contains('tr', 'Intégration Verseau 1').contains('Succès').should('be.visible');
});

Then('le motif de rejet MASA est consultable', () => {
  cy.contains('tr', 'Intégration Verseau 1').within(() => {
    cy.contains('Erreur').should('be.visible');
    cy.contains(`${masaReport} : Rejeté`).should('be.visible');
  });
});

Then('ses résultats de contrôle sont consultables', () => {
  cy.request<unknown[]>(`http://localhost:3000/api/depot/${depotId}/controle`)
    .its('body')
    .should('have.length.greaterThan', 0);
  cy.contains('tr', filename).contains('a', 'Voir').click();
  cy.location('pathname').should('eq', `/controle/${depotId}`);
  cy.contains('h1', 'Résultats des contrôles').should('be.visible');
  // Successful controls are hidden by the page's default filters.
  cy.get('[data-testid="clickable-stat-card-Succès"] button').click();
  cy.contains('h2', 'Contrôles métiers, référentiels et de cohérence des données (ROSEAU)').should('be.visible');
});

Then("je consulte l'erreur du fichier sur la page des contrôles", () => {
  cy.contains('tr', failedFilename, { timeout: 20000 }).contains('a', 'Voir').click();
  cy.location('pathname').should('eq', `/controle/${depotId}`);
  cy.contains('h1', 'Résultats des contrôles').should('be.visible');
  cy.contains('tr', 'CTL024').within(() => {
    cy.contains('Échec').should('be.visible');
    cy.contains("Le code Sandre 9999 du type d'ouvrage de dépollution est inconnu").should('be.visible');
  });
});

When("je sélectionne un fichier d'autosurveillance pour un ouvrage non autorisé", () => {
  cy.intercept('GET', '**/api/depot/droits-de-depot*').as('droitsDeDepot');
  cy.intercept('POST', '**/api/depot/*/upload/complete').as('uploadRefuse');
  cy.visit('/depot/upload');
  cy.get('input[type="file"]').selectFile('fixtures/files/depot-sans-droits.xml');
});

Then('mes droits de dépôt sur ce fichier sont refusés', () => {
  cy.wait('@droitsDeDepot').then(({ response }) => {
    expect(response?.statusCode).to.eq(200);
    expect(response?.body).to.deep.eq({ authorized: false, errorCode: 'DROITS_INSUFFISANTS' });
  });
  cy.contains('Vous n’avez pas les droits nécessaires pour déposer ce fichier.').should('be.visible');
});

Then('je ne peux pas finaliser le dépôt', () => {
  cy.contains('button', 'Confirmer le dépôt').should('be.disabled');
  cy.get('@uploadRefuse.all').should('have.length', 0);
  cy.location('pathname').should('eq', '/depot/upload');
});
